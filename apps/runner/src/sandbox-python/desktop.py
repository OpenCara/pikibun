#!/usr/bin/python3 -I
import base64
import hashlib
import hmac
import http.server
import os
import posixpath
import secrets
import shutil
import signal
import socket
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from typing import Any, Dict, List, MutableMapping, Optional, Tuple

VIEWER_DIRECTORIES = ('/usr/share/novnc', '/usr/share/webapps/novnc', '/usr/share/noVNC', '/usr/local/share/novnc')
VIEWER_PAGE = 'vnc.html?autoconnect=true&resize=scale&reconnect=true&reconnect_delay=1000&path=websockify'
WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
MAX_VIEWERS = 16
MAX_FRAME = 16 * 1024 * 1024
DISPLAY_WAIT_SECONDS = 30
DISPLAY_ATTEMPTS = 5
IDLE_SECONDS = 90
SIZE_LIMITS = (320, 240, 3840, 2160)
CONTENT_TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
    '.ico': 'image/x-icon', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.oga': 'audio/ogg', '.woff': 'font/woff',
    '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
}
FONTS_CONF = '''<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/usr/share/fonts</dir>
  <dir>/usr/local/share/fonts</dir>
  <cachedir>{cache}</cachedir>
{includes}
</fontconfig>
'''
FONT_RULES = ('30-metric-aliases.conf', '40-nonlatin.conf', '45-generic.conf', '45-latin.conf', '49-sansserif.conf',
              '60-generic.conf', '60-latin.conf', '65-nonlatin.conf')
XVNC_NAMES = ('Xvnc', 'Xtigervnc')
XVNC_PACKAGES = ('TigerVNC\'s Xvnc: tigervnc-standalone-server on Debian and Ubuntu, tigervnc-server-minimal on Fedora, '
                 'tigervnc on Arch')
VIEWER_PACKAGES = 'noVNC\'s files: the novnc package (Debian, Ubuntu, Fedora, Arch)'
TUNNEL_SUFFIX = '.trycloudflare.com'
SECRET_VARIABLE = 'PIKIBUN_DESKTOP_SECRET'
SECRET_COOKIE = 'pikibun_desktop'
SECRET_LENGTH = 22
SECRET_CHARACTERS = frozenset('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_')
SOCKET_BASE_LIMIT = 72
XVNC_HELP_SECONDS = 10
X11_SOCKETS = '/tmp/.X11-unix'
AUTHORITY_FILE = 'Xauthority'
AUTHORITY_FAMILY_WILD = 65535
AUTHORITY_NAME = b'MIT-MAGIC-COOKIE-1'
COOKIE_BYTES = 16
DEFAULT_PORTS = {'http': '80', 'https': '443', 'ws': '80', 'wss': '443'}


class DesktopError(Exception):
    pass


def say(message: str) -> None:
    sys.stdout.write('pikibun-desktop: ' + message + '\n')
    sys.stdout.flush()


USAGE = 'usage: pikibun-desktop --port <port> [--size <width>x<height>] [--web <directory>] [--idle <seconds>] -- <program> [args...]'


def parse(arguments: List[str]) -> Tuple[int, Tuple[int, int], Optional[str], float, List[str]]:
    port = 0
    size = (1280, 800)
    web: Optional[str] = None
    idle = float(IDLE_SECONDS)
    rest = list(arguments)
    while rest and rest[0] != '--':
        if len(rest) < 2:
            raise DesktopError(USAGE)
        name, value = rest[0], rest[1]
        rest = rest[2:]
        if name == '--port' and value.isdigit() and 0 < int(value) < 65536:
            port = int(value)
        elif name == '--size':
            parts = value.split('x')
            if len(parts) != 2 or not all(part.isdigit() for part in parts):
                raise DesktopError('the size is <width>x<height>, such as 1280x800')
            width, height = int(parts[0]), int(parts[1])
            if not (SIZE_LIMITS[0] <= width <= SIZE_LIMITS[2] and SIZE_LIMITS[1] <= height <= SIZE_LIMITS[3]):
                raise DesktopError('a desktop is from %dx%d to %dx%d' % SIZE_LIMITS)
            size = (width, height)
        elif name == '--web':
            web = value
        elif name == '--idle' and value.isdigit() and 0 < int(value) <= 3600:
            idle = float(value)
        else:
            raise DesktopError('unknown option ' + name)
    if not rest or rest[0] != '--' or len(rest) < 2 or not port:
        raise DesktopError(USAGE)
    return port, size, web, idle, rest[1:]


def viewer_directory(given: Optional[str]) -> str:
    for directory in ([given] if given else list(VIEWER_DIRECTORIES)):
        if os.path.isfile(os.path.join(directory, 'vnc.html')) and os.path.isfile(os.path.join(directory, 'core', 'rfb.js')):
            return os.path.realpath(directory)
    raise DesktopError('a desktop needs ' + VIEWER_PACKAGES + ', which the host lacks: its owner installs it')


def find_xvnc(env: Dict[str, str]) -> str:
    for name in XVNC_NAMES:
        found = shutil.which(name, path=env.get('PATH') or '/usr/bin:/bin')
        if found:
            return found
    raise DesktopError('a desktop needs ' + XVNC_PACKAGES + ', which the host lacks: its owner installs it')


def check_xvnc(xvnc: str, env: Dict[str, str]) -> None:
    try:
        probe = subprocess.run([xvnc, '-help'], env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                               timeout=XVNC_HELP_SECONDS)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise DesktopError('could not ask Xvnc which options it takes: %s' % (getattr(error, 'strerror', None) or error)) from error
    if b'rfbunixpath' not in probe.stdout.lower():
        raise DesktopError('this host\'s Xvnc has no -rfbunixpath, so its display would answer on a TCP port any local user reaches: '
                           'a desktop needs TigerVNC 1.9 or later (' + XVNC_PACKAGES + '), which the host\'s owner installs')


def secret_from(env: MutableMapping[str, str]) -> str:
    secret = env.pop(SECRET_VARIABLE, '')
    if len(secret) < SECRET_LENGTH or not set(secret) <= SECRET_CHARACTERS:
        raise DesktopError('a desktop takes a secret of at least %d URL-safe characters from its starter, in %s' % (SECRET_LENGTH, SECRET_VARIABLE))
    return secret


def presented(cookies: List[str], secret: str) -> bool:
    expected = secret.encode('ascii')
    found = False
    for header in cookies:
        for part in header.split(';'):
            name, equals, value = part.strip().partition('=')
            if equals and name.strip() == SECRET_COOKIE and hmac.compare_digest(value.strip().encode('latin-1', 'replace'), expected):
                found = True
    return found


def free_display(first: int) -> int:
    for number in range(first, 200):
        if not os.path.exists('/tmp/.X11-unix/X%d' % number) and not os.path.exists('/tmp/.X%d-lock' % number):
            return number
    raise DesktopError('no free display number')


def socket_directory() -> str:
    for base in (os.environ.get('TMPDIR') or '/tmp', '/tmp'):
        if len(base) > SOCKET_BASE_LIMIT:
            continue
        try:
            return tempfile.mkdtemp(prefix='pikibun-vnc-', dir=base)
        except OSError:
            continue
    raise DesktopError('no directory for the display\'s socket: TMPDIR is too long for a Unix socket\'s path, and /tmp can\'t be written')


def write_authority(path: str, display: int) -> None:
    fields = (b'', str(display).encode('ascii'), AUTHORITY_NAME, secrets.token_bytes(COOKIE_BYTES))
    record = struct.pack('!H', AUTHORITY_FAMILY_WILD) + b''.join(struct.pack('!H', len(field)) + field for field in fields)
    try:
        handle = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
        with os.fdopen(handle, 'wb') as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(record)
    except OSError as error:
        raise DesktopError('could not write the display\'s Xauthority file: %s' % (error.strerror or error)) from error


def path_socket_possible() -> bool:
    if not os.path.lexists(X11_SOCKETS):
        return os.access('/tmp', os.W_OK | os.X_OK)
    return os.path.isdir(X11_SOCKETS) and not os.path.islink(X11_SOCKETS) and os.access(X11_SOCKETS, os.W_OK | os.X_OK)


def local_listeners() -> List[str]:
    if sys.platform.startswith('linux') and path_socket_possible():
        return ['-nolisten', 'local']
    return []


def rfb_connection(path: str, timeout: float) -> socket.socket:
    connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        connection.settimeout(timeout)
        connection.connect(path)
    except OSError:
        connection.close()
        raise
    return connection


def answers(path: str) -> bool:
    try:
        connection = rfb_connection(path, 0.5)
    except OSError:
        return False
    connection.close()
    return True


def fonts_config() -> Optional[str]:
    if os.path.exists('/etc/fonts/fonts.conf'):
        return None
    temporary = os.environ.get('TMPDIR') or '/tmp'
    cache = os.path.join(os.environ.get('XDG_CACHE_HOME') or os.path.join(os.environ.get('HOME', '.'), '.cache'), 'fontconfig')
    rules = [os.path.join('/usr/share/fontconfig/conf.avail', name) for name in FONT_RULES]
    includes = '\n'.join('  <include ignore_missing="yes">' + path + '</include>' for path in rules if os.path.exists(path))
    os.makedirs(temporary, exist_ok=True)
    path = os.path.join(temporary, 'pikibun-desktop-fonts.conf')
    with open(path, 'w') as handle:
        handle.write(FONTS_CONF.format(cache=cache, includes=includes))
    return path


def program_environment(display: int, authority: str) -> Dict[str, str]:
    env = dict(os.environ)
    env['DISPLAY'] = ':%d' % display
    env['XAUTHORITY'] = authority
    for name in ('WAYLAND_DISPLAY', 'WAYLAND_SOCKET'):
        env.pop(name, None)
    env.setdefault('GDK_BACKEND', 'x11')
    env.setdefault('QT_QPA_PLATFORM', 'xcb')
    env.setdefault('SDL_VIDEODRIVER', 'x11')
    runtime = os.path.join(os.environ.get('TMPDIR') or '/tmp', 'pikibun-desktop-%d' % display)
    os.makedirs(runtime, mode=0o700, exist_ok=True)
    env.setdefault('XDG_RUNTIME_DIR', runtime)
    fonts = fonts_config()
    if fonts:
        env['FONTCONFIG_FILE'] = fonts
    return env


def split_host(value: str) -> Optional[Tuple[str, str]]:
    value = value.strip().lower()
    if not value or any(character in value for character in ' /\\@?#,'):
        return None
    if value.startswith('['):
        end = value.find(']')
        if end < 0:
            return None
        name, rest = value[:end + 1], value[end + 1:]
    else:
        name, colon, port = value.partition(':')
        rest = colon + port
    if rest and not (rest.startswith(':') and rest[1:].isdigit()):
        return None
    return (name, rest[1:]) if name else None


def loopback_name(name: str) -> bool:
    if name in ('localhost', '[::1]') or name.endswith('.localhost'):
        return True
    parts = name.split('.')
    return len(parts) == 4 and parts[0] == '127' and all(part.isdigit() and int(part) < 256 for part in parts)


def tunnel_name(name: str) -> bool:
    label = name[:-len(TUNNEL_SUFFIX)] if name.endswith(TUNNEL_SUFFIX) else ''
    return bool(label) and all(character.isalnum() or character == '-' for character in label)


def allowed_host(header: Optional[str]) -> Optional[Tuple[str, str]]:
    found = split_host(header or '')
    if found is None or not (loopback_name(found[0]) or tunnel_name(found[0])):
        return None
    return found


def same_origin(origin: Optional[str], host: Tuple[str, str]) -> bool:
    if origin is None:
        return True
    parts = urllib.parse.urlsplit(origin.strip())
    found = split_host(parts.netloc) if parts.scheme in DEFAULT_PORTS else None
    if found is None:
        return False
    default = DEFAULT_PORTS[parts.scheme]
    return found[0] == host[0] and (found[1] or default) == (host[1] or default)


def accept_key(key: str) -> str:
    return base64.b64encode(hashlib.sha1((key + WEBSOCKET_GUID).encode('ascii')).digest()).decode('ascii')


def frame(opcode: int, payload: bytes) -> bytes:
    length = len(payload)
    if length < 126:
        head = struct.pack('!BB', 0x80 | opcode, length)
    elif length < 65536:
        head = struct.pack('!BBH', 0x80 | opcode, 126, length)
    else:
        head = struct.pack('!BBQ', 0x80 | opcode, 127, length)
    return head + payload


def read_exactly(stream: Any, count: int) -> bytes:
    chunks: List[bytes] = []
    while count > 0:
        chunk = stream.read(count)
        if not chunk:
            raise EOFError()
        chunks.append(chunk)
        count -= len(chunk)
    return b''.join(chunks)


def read_frame(stream: Any) -> Tuple[int, bytes]:
    first, second = struct.unpack('!BB', read_exactly(stream, 2))
    opcode = first & 0x0F
    length = second & 0x7F
    if length == 126:
        length = struct.unpack('!H', read_exactly(stream, 2))[0]
    elif length == 127:
        length = struct.unpack('!Q', read_exactly(stream, 8))[0]
    if not second & 0x80:
        raise EOFError()
    if length > MAX_FRAME:
        raise EOFError()
    mask = read_exactly(stream, 4)
    data = bytearray(read_exactly(stream, length))
    for index in range(length):
        data[index] ^= mask[index % 4]
    return opcode, bytes(data)


class Bridge:
    def __init__(self, handler: http.server.BaseHTTPRequestHandler, rfb: str, idle: float):
        self.handler = handler
        self.rfb = rfb
        self.idle = idle
        self.heard = time.monotonic()
        self.lock = threading.Lock()
        self.closed = threading.Event()

    def send(self, opcode: int, payload: bytes) -> None:
        with self.lock:
            self.handler.connection.sendall(frame(opcode, payload))

    def from_display(self, display: socket.socket) -> None:
        try:
            while not self.closed.is_set():
                data = display.recv(65536)
                if not data:
                    break
                self.send(0x2, data)
        except OSError:
            pass
        finally:
            self.close(display)

    def keep_alive(self, display: socket.socket) -> None:
        while not self.closed.wait(self.idle / 3):
            if time.monotonic() - self.heard > self.idle:
                self.close(display)
                return
            try:
                self.send(0x9, b'pikibun')
            except OSError:
                self.close(display)
                return

    def close(self, display: socket.socket) -> None:
        if self.closed.is_set():
            return
        self.closed.set()
        try:
            self.send(0x8, struct.pack('!H', 1000))
        except OSError:
            pass
        for end in (display, self.handler.connection):
            try:
                end.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    def run(self) -> None:
        try:
            display = rfb_connection(self.rfb, 10)
        except OSError:
            self.send(0x8, struct.pack('!H', 1011))
            return
        display.settimeout(None)
        threading.Thread(target=self.from_display, args=(display,), daemon=True).start()
        threading.Thread(target=self.keep_alive, args=(display,), daemon=True).start()
        try:
            while not self.closed.is_set():
                opcode, payload = read_frame(self.handler.rfile)
                self.heard = time.monotonic()
                if opcode in (0x0, 0x1, 0x2):
                    display.sendall(payload)
                elif opcode == 0x9:
                    self.send(0xA, payload)
                elif opcode == 0x8:
                    break
        except (EOFError, OSError, struct.error):
            pass
        finally:
            self.close(display)
            display.close()


def handler_for(root: str, rfb: str, secret: str, viewers: threading.Semaphore, idle: float) -> Any:
    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        server_version = 'pikibun-desktop'
        sys_version = ''

        def log_message(self, format: str, *args: Any) -> None:
            pass

        def answer(self, status: int, body: bytes = b'', headers: Optional[Dict[str, str]] = None, head: bool = False) -> None:
            self.send_response(status)
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-cache')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            if not head:
                self.wfile.write(body)

        def upgrade(self) -> None:
            key = self.headers.get('Sec-WebSocket-Key', '')
            offered = [item.strip() for item in self.headers.get('Sec-WebSocket-Protocol', '').split(',') if item.strip()]
            if not key or self.headers.get('Sec-WebSocket-Version', '') != '13' or (offered and 'binary' not in offered):
                self.answer(400, b'A WebSocket of version 13, binary\n', {'Content-Type': 'text/plain; charset=utf-8'})
                return
            if not viewers.acquire(blocking=False):
                self.answer(503, b'Too many viewers\n', {'Content-Type': 'text/plain; charset=utf-8'})
                return
            try:
                self.send_response(101)
                self.send_header('Upgrade', 'websocket')
                self.send_header('Connection', 'Upgrade')
                self.send_header('Sec-WebSocket-Accept', accept_key(key))
                if offered:
                    self.send_header('Sec-WebSocket-Protocol', 'binary')
                self.end_headers()
                self.wfile.flush()
                Bridge(self, rfb, idle).run()
            finally:
                viewers.release()
                self.close_connection = True

        def serve(self, head: bool) -> None:
            host = allowed_host(self.headers.get('Host'))
            if host is None:
                self.answer(403, b'This desktop answers at its own address only: localhost, or its tunnel\'s\n',
                            {'Content-Type': 'text/plain; charset=utf-8'}, head)
                self.close_connection = True
                return
            path = urllib.parse.urlsplit(self.path).path
            if path == '/' or path == '':
                self.answer(302, b'', {'Location': VIEWER_PAGE}, head)
                return
            if path.rstrip('/') == '/websockify' and 'websocket' in self.headers.get('Upgrade', '').lower() and not head:
                if not same_origin(self.headers.get('Origin'), host):
                    self.answer(403, b'This desktop is driven from its own page only\n', {'Content-Type': 'text/plain; charset=utf-8'})
                    self.close_connection = True
                    return
                if not presented(self.headers.get_all('Cookie') or [], secret):
                    self.answer(403, b'This desktop is driven through its session only: its tunnel, or the session\'s browser\n',
                                {'Content-Type': 'text/plain; charset=utf-8'})
                    self.close_connection = True
                    return
                self.upgrade()
                return
            relative = posixpath.normpath('/' + urllib.parse.unquote(path)).lstrip('/')
            target = os.path.join(root, relative)
            if not relative or relative.startswith('..') or '\x00' in relative or not os.path.isfile(target):
                self.answer(404, b'Not found\n', {'Content-Type': 'text/plain; charset=utf-8'}, head)
                return
            try:
                with open(target, 'rb') as handle:
                    body = handle.read()
            except OSError:
                self.answer(404, b'Not found\n', {'Content-Type': 'text/plain; charset=utf-8'}, head)
                return
            kind = CONTENT_TYPES.get(os.path.splitext(target)[1].lower(), 'application/octet-stream')
            self.answer(200, body, {'Content-Type': kind}, head)

        def do_GET(self) -> None:
            self.serve(False)

        def do_HEAD(self) -> None:
            self.serve(True)

    return Handler


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def server_bind(self) -> None:
        socketserver.TCPServer.server_bind(self)
        self.server_name = 'localhost'
        self.server_port = int(self.server_address[1])


class Server6(Server):
    address_family = socket.AF_INET6


def serve(port: int, root: str, rfb: str, secret: str, idle: float) -> List[http.server.HTTPServer]:
    viewers = threading.Semaphore(MAX_VIEWERS)
    handler = handler_for(root, rfb, secret, viewers, idle)
    servers: List[http.server.HTTPServer] = [Server(('127.0.0.1', port), handler)]
    try:
        servers.append(Server6(('::1', port), handler))
    except OSError:
        pass
    for server in servers:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    return servers


def stop(process: Optional['subprocess.Popen[bytes]']) -> None:
    if process is None or process.poll() is not None:
        return
    for sent in (signal.SIGTERM, signal.SIGKILL):
        try:
            process.send_signal(sent)
        except OSError:
            return
        try:
            process.wait(timeout=3)
            return
        except subprocess.TimeoutExpired:
            continue


def start_display(xvnc: str, size: Tuple[int, int], stopping: List[bool], sockets: str, authority: str) -> Tuple['subprocess.Popen[bytes]', int, str]:
    first = 1
    listeners = local_listeners()
    for _attempt in range(DISPLAY_ATTEMPTS):
        display = free_display(first)
        rfb = os.path.join(sockets, 'rfb-%d' % display)
        write_authority(authority, display)
        server_args = ([xvnc, ':%d' % display, '-geometry', '%dx%d' % size, '-depth', '24', '-rfbport', '-1', '-rfbunixpath', rfb,
                        '-rfbunixmode', '0600', '-localhost', '-SecurityTypes', 'None', '-AlwaysShared', '-nolisten', 'tcp']
                       + listeners + ['-auth', authority, '-desktop', 'Pikibun'])
        try:
            server_process = subprocess.Popen(server_args, stdin=subprocess.DEVNULL)
        except OSError as error:
            raise DesktopError('could not start Xvnc: %s' % (error.strerror or error)) from error
        until = time.monotonic() + DISPLAY_WAIT_SECONDS
        while not answers(rfb):
            if server_process.poll() is not None:
                break
            if stopping or time.monotonic() >= until:
                stop(server_process)
                raise DesktopError('Xvnc\'s display was not ready within %d seconds' % DISPLAY_WAIT_SECONDS)
            time.sleep(0.1)
        else:
            return server_process, display, rfb
        say('Xvnc exited (%s) before display :%d was ready: another desktop may have taken it; trying the next display'
            % (server_process.returncode, display))
        first = display + 1
    raise DesktopError('Xvnc could not start a display in %d attempts' % DISPLAY_ATTEMPTS)


def main() -> int:
    try:
        port, size, web, idle, argv = parse(sys.argv[1:])
        secret = secret_from(os.environ)
        root = viewer_directory(web)
        env = dict(os.environ)
        xvnc = find_xvnc(env)
        check_xvnc(xvnc, env)
    except DesktopError as error:
        say(str(error))
        return 2
    stopping: List[bool] = []

    def stopped(_signal: int, _frame: Any) -> None:
        stopping.append(True)

    signal.signal(signal.SIGTERM, stopped)
    signal.signal(signal.SIGINT, stopped)
    try:
        sockets = socket_directory()
    except DesktopError as error:
        say(str(error))
        return 1
    authority = os.path.join(sockets, AUTHORITY_FILE)
    try:
        server_process, display, rfb = start_display(xvnc, size, stopping, sockets, authority)
    except DesktopError as error:
        shutil.rmtree(sockets, ignore_errors=True)
        say(str(error))
        return 1
    program: Optional['subprocess.Popen[bytes]'] = None
    servers: List[http.server.HTTPServer] = []
    try:
        try:
            program = subprocess.Popen(argv, env=program_environment(display, authority), stdin=subprocess.DEVNULL)
        except OSError as error:
            say('could not start %s: %s' % (argv[0], error.strerror or error))
            return 1
        try:
            servers = serve(port, root, rfb, secret, idle)
        except OSError as error:
            say('could not listen on port %d: %s' % (port, error.strerror or error))
            return 1
        say('display :%d (%dx%d) is on port %d' % (display, size[0], size[1], port))
        while not stopping:
            if program.poll() is not None:
                say('%s exited (%s): the desktop closes' % (argv[0], program.returncode))
                return program.returncode if program.returncode >= 0 else 128 - program.returncode
            if server_process.poll() is not None:
                say('Xvnc exited (%s): the desktop is gone' % server_process.returncode)
                return 1
            time.sleep(0.2)
        return 0
    finally:
        for server in servers:
            server.shutdown()
            server.server_close()
        stop(program)
        stop(server_process)
        shutil.rmtree(sockets, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main())
