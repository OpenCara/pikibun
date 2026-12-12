#!/usr/bin/python3 -I
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

NODE_PROGRAMS = ('node', 'npm', 'npx', 'pnpm', 'yarn', 'corepack')
NODE_ENVIRONMENT = 'NO_COLOR=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 npm_config_yes=true'
PYTHON_PROGRAMS = ('python3', 'pip', 'pip3', 'uv', 'uvx', 'poetry', 'pytest')
PYTHON_ENVIRONMENT = 'NO_COLOR=1 PIP_NO_INPUT=1 PIP_DISABLE_PIP_VERSION_CHECK=1 POETRY_NO_INTERACTION=1 UV_NO_PROGRESS=1'
MARK = '\x1epikibun-service '
DESKTOP = '/opt/pikibun/desktop/pikibun-desktop'
SECRET_VARIABLE = 'PIKIBUN_DESKTOP_SECRET'
MAX_CONNECTIONS = 256
RELAY_DRAIN_SECONDS = 60
REAPER_SOURCE = r'''
import os, signal, sys, time
groups = set()
for line in sys.stdin:
    line = line.strip()
    if line.startswith('-') and line[1:].isdigit():
        groups.discard(int(line[1:]))
    elif line.isdigit():
        groups.add(int(line))
for sent in (signal.SIGTERM, signal.SIGKILL):
    for group in list(groups):
        try:
            os.killpg(group, sent)
        except OSError:
            groups.discard(group)
    if not groups:
        break
    time.sleep(3)
'''


class ServiceError(Exception):
    pass


def notice(kind: str, **fields: Any) -> None:
    sys.stdout.write(MARK + json.dumps(dict(fields, kind=kind), ensure_ascii=True) + '\n')
    sys.stdout.flush()


def launch(spec: Dict[str, Any], node_bin: Optional[str], desktop_driver: str = DESKTOP) -> Tuple[List[str], str, Dict[str, str]]:
    program = spec.get('program')
    directory = os.path.abspath(spec.get('directory') or '.')
    env = dict(os.environ)
    env.pop(SECRET_VARIABLE, None)
    first: List[str] = []
    if program in NODE_PROGRAMS:
        fixed = NODE_ENVIRONMENT
        if node_bin:
            first.append(node_bin)
    elif program in PYTHON_PROGRAMS:
        fixed = PYTHON_ENVIRONMENT
        if spec.get('venv'):
            venv = os.path.join(directory, spec['venv'])
            first.append(os.path.join(venv, 'bin'))
            env['VIRTUAL_ENV'] = venv
    else:
        raise ServiceError('serve runs one of ' + ', '.join(NODE_PROGRAMS + PYTHON_PROGRAMS) + ', not ' + str(program))
    for item in fixed.split():
        name, value = item.split('=', 1)
        env[name] = value
    env['PATH'] = ':'.join(first + [os.environ.get('PATH') or '/usr/bin:/bin', '/usr/local/bin'])
    argv = desktop(spec, [str(program)] + [str(arg) for arg in spec.get('args') or []], desktop_driver)
    if spec.get('desktop') is not None:
        env[SECRET_VARIABLE] = secrets.token_urlsafe(32)
    return argv, directory, env


def desktop(spec: Dict[str, Any], argv: List[str], driver: str = DESKTOP) -> List[str]:
    screen = spec.get('desktop')
    if screen is None:
        return argv
    if not isinstance(screen, dict) or type(screen.get('width')) is not int or type(screen.get('height')) is not int:
        raise ServiceError('desktop is {width, height}')
    if not os.path.isfile(driver):
        raise ServiceError('this sandbox has no desktop helper: the host\'s connector is older than desktops')
    return [sys.executable or 'python3', '-I', driver, '--port', str(spec['port']), '--size', '%dx%d' % (screen['width'], screen['height']), '--'] + argv


def port_open(port: int) -> bool:
    return connect(port, 0.5) is not None


def connect(port: int, timeout: Optional[float] = None) -> Optional[socket.socket]:
    for family, address in ((socket.AF_INET, '127.0.0.1'), (socket.AF_INET6, '::1')):
        try:
            upstream = socket.socket(family, socket.SOCK_STREAM)
        except OSError:
            continue
        try:
            upstream.settimeout(timeout if timeout is not None else 10)
            upstream.connect((address, port))
            upstream.settimeout(None)
            return upstream
        except OSError:
            upstream.close()
    return None


def stop_group(process: 'subprocess.Popen[bytes]') -> None:
    for sent in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sent)
        except OSError:
            return
        try:
            process.wait(timeout=3)
            return
        except subprocess.TimeoutExpired:
            continue


class Reaper:
    def __init__(self) -> None:
        self.process = subprocess.Popen([sys.executable, '-I', '-c', REAPER_SOURCE], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                        stderr=subprocess.DEVNULL, start_new_session=True)

    def tell(self, line: str) -> None:
        stream = self.process.stdin
        if stream is None:
            return
        try:
            stream.write((line + '\n').encode('ascii'))
            stream.flush()
        except (OSError, ValueError):
            pass

    def close(self) -> None:
        if self.process.stdin is not None:
            try:
                self.process.stdin.close()
            except OSError:
                pass


def watch_parent(stopping: List[bool]) -> None:
    try:
        while os.read(0, 4096):
            pass
    except OSError:
        pass
    stopping.append(True)


def copy_output(process: 'subprocess.Popen[bytes]') -> None:
    stream = process.stdout
    if stream is None:
        return
    for line in iter(stream.readline, b''):
        text = line.decode('utf-8', 'replace').rstrip('\n')
        sys.stdout.write(text.replace('\x1e', ' ') + '\n')
        sys.stdout.flush()


def pump(source: socket.socket, target: socket.socket) -> None:
    try:
        while True:
            data = source.recv(65536)
            if not data:
                break
            target.sendall(data)
    except OSError:
        pass
    finally:
        try:
            target.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def relay(client: socket.socket, port: int, slots: threading.Semaphore) -> None:
    try:
        upstream = connect(port)
        if upstream is None:
            return
        back = threading.Thread(target=pump, args=(upstream, client), daemon=True)
        back.start()
        pump(client, upstream)
        back.join(RELAY_DRAIN_SECONDS)
        for end in (upstream, client):
            try:
                end.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        back.join(5)
        upstream.close()
    finally:
        client.close()
        slots.release()


def listen(path: str, port: int) -> socket.socket:
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    listener.bind(path)
    os.chmod(path, 0o600)
    listener.listen(64)
    slots = threading.Semaphore(MAX_CONNECTIONS)

    def accept() -> None:
        while True:
            try:
                client, _ = listener.accept()
            except OSError:
                return
            slots.acquire()
            threading.Thread(target=relay, args=(client, port, slots), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()
    return listener


def main() -> int:
    args = sys.argv[1:]
    socket_path = None
    node_bin = None
    desktop_driver = DESKTOP
    host = False
    while args and args[0] == '--host' or len(args) > 1 and args[0] in ('--socket', '--node-bin', '--desktop'):
        if args[0] == '--host':
            host = True
            args = args[1:]
            continue
        if args[0] == '--socket':
            socket_path = args[1]
        elif args[0] == '--desktop':
            desktop_driver = args[1]
        else:
            node_bin = args[1]
        args = args[2:]
    if len(args) != 1 or not socket_path:
        notice('error', message="usage: pikibun-service --socket <path> [--node-bin <directory>] [--host] [--desktop <desktop driver>] '<serve as JSON>'")
        return 2
    try:
        spec = json.loads(args[0])
        if not isinstance(spec, dict) or type(spec.get('port')) is not int or not 0 < spec['port'] < 65536:
            raise ValueError('serve names its port')
        argv, directory, env = launch(spec, node_bin, desktop_driver)
    except (ValueError, ServiceError) as error:
        notice('error', message=str(error))
        return 2
    port = spec['port']
    if host and port_open(port):
        notice('error', message='port %d already answers on this host before %s starts: another program listens there, '
               'perhaps another session\'s server, so serve on a free port' % (port, argv[0]))
        return 1
    reaper = Reaper() if host else None
    try:
        return supervise(argv, directory, env, spec, socket_path, reaper)
    finally:
        if reaper is not None:
            reaper.close()


def supervise(argv: List[str], directory: str, env: Dict[str, str], spec: Dict[str, Any], socket_path: str, reaper: Optional[Reaper]) -> int:
    port = spec['port']
    try:
        process = subprocess.Popen(argv, cwd=directory, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, start_new_session=True)
    except OSError as error:
        notice('error', message='could not start %s: %s' % (argv[0], error.strerror or error))
        return 1
    if reaper is not None:
        reaper.tell(str(process.pid))
    stopping: List[bool] = []

    def stop(_signal: int, _frame: Any) -> None:
        stopping.append(True)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    if reaper is not None:
        threading.Thread(target=watch_parent, args=(stopping,), daemon=True).start()
    copier = threading.Thread(target=copy_output, args=(process,), daemon=True)
    copier.start()
    wait = spec.get('timeout_seconds', 60)
    until = time.monotonic() + wait
    while not port_open(port):
        if process.poll() is not None:
            copier.join(2)
            notice('error', message='%s exited (%s) before port %d answered' % (argv[0], process.returncode, port))
            return 1
        if time.monotonic() >= until or stopping:
            stop_group(process)
            copier.join(2)
            notice('error', message='port %d did not answer within %d seconds of %s starting' % (port, wait, argv[0]))
            return 1
        time.sleep(0.2)
    try:
        listener = listen(socket_path, port)
    except OSError as error:
        stop_group(process)
        notice('error', message='could not listen for the tunnel: %s' % (error.strerror or error))
        return 1
    if SECRET_VARIABLE in env:
        notice('ready', port=port, desktop=env[SECRET_VARIABLE])
    else:
        notice('ready', port=port)
    while process.poll() is None:
        if stopping:
            stop_group(process)
            break
        time.sleep(0.2)
    code = process.wait()
    copier.join(2)
    listener.close()
    notice('exited', code=code)
    return 0 if stopping else (code if code > 0 else 128 - code)


if __name__ == '__main__':
    sys.exit(main())
