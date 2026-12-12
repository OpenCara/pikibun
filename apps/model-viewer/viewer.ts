import {
  AnimationMixer, Box3, BufferGeometry, Color, DirectionalLight, DoubleSide, Group, HemisphereLight, Loader, LoadingManager, Mesh,
  MeshStandardMaterial, NeutralToneMapping, Object3D, PerspectiveCamera, PMREMGenerator, Points, PointsMaterial, Scene, SRGBColorSpace, Texture,
  TextureLoader, Timer, Vector3, WebGLRenderer, type AnimationAction, type AnimationClip,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { ThreeMFLoader } from "three/examples/jsm/loaders/3MFLoader.js";
import { ColladaLoader } from "three/examples/jsm/loaders/ColladaLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MTLLoader } from "three/examples/jsm/loaders/MTLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { TDSLoader } from "three/examples/jsm/loaders/TDSLoader.js";
import { TGALoader } from "three/examples/jsm/loaders/TGALoader.js";
import { USDLoader } from "three/examples/jsm/loaders/USDLoader.js";
import { VRMLLoader } from "three/examples/jsm/loaders/VRMLLoader.js";
import dracoWrapper from "three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?text";
import dracoWasm from "three/examples/jsm/libs/draco/gltf/draco_decoder.wasm";
import { hostMessage, modelViewerLimits, type ViewerMessage } from "../../packages/shared/src/model-viewer.js";

interface Bridge { postMessage(data: string): void }
interface Transfer { bytes: Uint8Array | null; offset: number; resolve(bytes: Uint8Array): void; reject(error: Error): void }
interface Opened { object: Object3D; clips: AnimationClip[]; zUp?: boolean }

const root = document.documentElement;
const format = root.dataset.format ?? "";
const status = document.getElementById("status")!;
const hint = document.getElementById("hint")!;
const bar = document.getElementById("bar")!;
const outbox: string[] = [];
const bridge = () => (window as unknown as { nsh?: Bridge }).nsh;

function send(message: ViewerMessage): void {
  outbox.push(JSON.stringify(message));
  flush();
}

function flush(): boolean {
  const target = bridge();
  if (!target) return false;
  for (const data of outbox.splice(0)) target.postMessage(data);
  return true;
}

const waiting = setInterval(() => { if (flush()) clearInterval(waiting); }, 50);

let failed = false;
function fail(message: string): void {
  if (failed) return;
  failed = true;
  status.textContent = message;
  status.style.display = "flex";
  bar.style.display = "none";
  send({ t: "error", message: message.slice(0, 500) });
}

function decode(data: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (text: string) => Uint8Array }).fromBase64;
  if (native) return native(data);
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const transfers = new Map<number, Transfer>();
function expect(id: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => { transfers.set(id, { bytes: null, offset: 0, resolve, reject }); });
}

function progress(received: number, size: number): void {
  status.textContent = size > 0 ? `Loading the model… ${Math.floor(received / size * 100)}%` : "Loading the model…";
}

addEventListener("message", event => {
  const message = hostMessage(event.data);
  if (!message) return;
  const transfer = transfers.get(message.id);
  if (!transfer) return;
  if (message.t === "begin") {
    transfer.bytes = new Uint8Array(message.size);
    transfer.offset = 0;
    if (message.id === 0) progress(0, message.size);
  } else if (message.t === "chunk") {
    const part = decode(message.data);
    if (!transfer.bytes || transfer.offset + part.length > transfer.bytes.length) {
      transfers.delete(message.id);
      transfer.reject(new Error("The file arrived longer than it said it was."));
      return;
    }
    transfer.bytes.set(part, transfer.offset);
    transfer.offset += part.length;
    if (message.id === 0) progress(transfer.offset, transfer.bytes.length);
  } else if (message.t === "end") {
    transfers.delete(message.id);
    if (!transfer.bytes || transfer.offset !== transfer.bytes.length) transfer.reject(new Error("The file arrived incomplete."));
    else transfer.resolve(transfer.bytes);
  } else {
    transfers.delete(message.id);
    transfer.reject(new Error(message.message));
  }
});

let nextId = 1;
const resources = new Map<string, Promise<Uint8Array | null>>();
let missing = 0;
let hintText = "";
function showHint(): void {
  hint.textContent = missing ? `${hintText} · ${missing === 1 ? "1 file it names is" : `${missing} files it names are`} missing` : hintText;
}
function resource(uri: string): Promise<Uint8Array | null> {
  const known = resources.get(uri);
  if (known) return known;
  let promise: Promise<Uint8Array | null>;
  if (nextId > modelViewerLimits.resources) promise = Promise.resolve(null);
  else {
    const id = nextId++;
    promise = expect(id).catch(() => null);
    send({ t: "need", id, uri: uri.slice(0, 2048) });
  }
  promise = promise.then(bytes => {
    if (!bytes) {
      missing++;
      showHint();
    }
    return bytes;
  });
  resources.set(uri, promise);
  return promise;
}

const main = expect(0);
send({ t: "ready" });

const exactBuffer = (bytes: Uint8Array): ArrayBuffer => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
  ? bytes.buffer : bytes.slice().buffer) as ArrayBuffer;
const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const local = (url: string) => /^(blob|data):/i.test(url);
const imageTypes: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", avif: "image/avif" };
const extension = (url: string) => /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(url)?.[1]?.toLowerCase() ?? "";

async function pixels(bytes: Uint8Array, url: string): Promise<HTMLImageElement | HTMLCanvasElement> {
  if (extension(url) === "tga") {
    const parsed = new TGALoader().parse(exactBuffer(bytes)) as unknown as { data: Uint8Array; width: number; height: number };
    const canvas = document.createElement("canvas");
    canvas.width = parsed.width;
    canvas.height = parsed.height;
    canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(parsed.data), parsed.width, parsed.height), 0, 0);
    return canvas;
  }
  const address = URL.createObjectURL(new Blob([exactBuffer(bytes)], { type: imageTypes[extension(url)] ?? "" }));
  const image = new Image();
  image.src = address;
  try {
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(address);
  }
}

type ImageTexture = Texture<HTMLImageElement>;
const textureLoad = TextureLoader.prototype.load;
function white(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, 1, 1);
  return canvas;
}

function hostTexture(url: string, onLoad?: (texture: ImageTexture) => void, onError?: (error: unknown) => void): ImageTexture {
  const texture = new Texture() as ImageTexture;
  resource(url).then(async bytes => {
    if (!bytes) throw new Error(`${url} isn't beside the model.`);
    texture.image = await pixels(bytes, url) as HTMLImageElement;
    texture.needsUpdate = true;
    onLoad?.(texture);
  }).catch(error => {
    texture.image = white() as unknown as HTMLImageElement;
    texture.needsUpdate = true;
    onError?.(error);
  });
  return texture;
}

TextureLoader.prototype.load = function (this: TextureLoader, url, onLoad, onProgress, onError) {
  const full = `${this.path ?? ""}${url}`;
  if (local(full)) return textureLoad.call(this, url, onLoad, onProgress, onError);
  return hostTexture(full, onLoad, onError);
};

class HostTextureLoader extends Loader<ImageTexture> {
  override load(url: string, onLoad?: (texture: ImageTexture) => void, onProgress?: (event: ProgressEvent) => void, onError?: (error: unknown) => void): ImageTexture {
    const full = `${this.path ?? ""}${url}`;
    if (local(full)) return textureLoad.call(new TextureLoader(this.manager), full, onLoad, onProgress, onError);
    return hostTexture(full, onLoad, onError);
  }
}

const blobUrls = new Map<string, string>();
const manager = new LoadingManager();
manager.setURLModifier(url => blobUrls.get(url) ?? url);
manager.addHandler(/\.(png|jpe?g|gif|webp|bmp|tga|avif)(?:[?#].*)?$/i, new HostTextureLoader(manager));

function blobUrl(part: BlobPart, type = ""): string {
  return URL.createObjectURL(new Blob([part], { type }));
}

function gltfJson(bytes: Uint8Array): { buffers?: { uri?: unknown }[] } | null {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length >= 20 && view.getUint32(0, true) === 0x46546c67) {
      if (view.getUint32(16, true) !== 0x4e4f534a) return null;
      return JSON.parse(textOf(bytes.subarray(20, 20 + view.getUint32(12, true))));
    }
    return JSON.parse(textOf(bytes));
  } catch {
    return null;
  }
}

async function openGltf(bytes: Uint8Array): Promise<Opened> {
  const json = gltfJson(bytes);
  if (!json) throw new Error("This isn't a glTF file three.js can read.");
  for (const buffer of json.buffers ?? []) {
    const uri = typeof buffer.uri === "string" ? buffer.uri : "";
    if (!uri || local(uri) || blobUrls.has(uri)) continue;
    const found = await resource(uri);
    if (!found) throw new Error(`The model's data file ${uri} isn't beside it in the worktree.`);
    blobUrls.set(uri, blobUrl(exactBuffer(found)));
  }
  blobUrls.set("pikibun-draco/draco_wasm_wrapper.js", blobUrl(dracoWrapper, "text/javascript"));
  blobUrls.set("pikibun-draco/draco_decoder.wasm", blobUrl(exactBuffer(dracoWasm), "application/wasm"));
  const draco = new DRACOLoader(manager).setDecoderPath("pikibun-draco/").setWorkerLimit(2);
  const loader = new GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
  const data = format === "glb" ? exactBuffer(bytes) : textOf(bytes);
  try {
    const gltf = await loader.parseAsync(data, "");
    return { object: gltf.scene ?? gltf.scenes[0] ?? new Group(), clips: gltf.animations };
  } finally {
    draco.dispose();
  }
}

async function openObj(bytes: Uint8Array): Promise<Opened> {
  const source = textOf(bytes);
  const loader = new OBJLoader(manager);
  for (const match of source.matchAll(/^[ \t]*mtllib[ \t]+(.+?)[ \t]*$/gm)) {
    const names = [match[1]!, ...match[1]!.split(/\s+/)];
    let library: Uint8Array | null = null;
    for (const name of new Set(names)) if ((library = await resource(name))) break;
    if (!library) continue;
    const materials = new MTLLoader(manager).parse(textOf(library), "");
    materials.preload();
    loader.setMaterials(materials);
    break;
  }
  return { object: loader.parse(source), clips: [] };
}

function plain(geometry: BufferGeometry, zUp: boolean, normals = false): Opened {
  const colors = Boolean(geometry.getAttribute("color"));
  if (!geometry.index && format === "ply") {
    const size = (geometry.boundingSphere ?? (geometry.computeBoundingSphere(), geometry.boundingSphere))?.radius ?? 1;
    return { object: new Points(geometry, new PointsMaterial({ size: size / 300, vertexColors: colors, color: colors ? 0xffffff : 0xb8bcc4 })), clips: [], zUp };
  }
  if (normals || !geometry.getAttribute("normal")) geometry.computeVertexNormals();
  const material = new MeshStandardMaterial({ color: colors ? 0xffffff : 0xb8bcc4, roughness: 0.55, metalness: 0.05, vertexColors: colors, side: DoubleSide });
  return { object: new Mesh(geometry, material), clips: [], zUp };
}

async function open(bytes: Uint8Array): Promise<Opened> {
  switch (format) {
    case "glb":
    case "gltf":
      return openGltf(bytes);
    case "obj":
      return openObj(bytes);
    case "fbx": {
      const object = new FBXLoader(manager).parse(exactBuffer(bytes), "");
      return { object, clips: object.animations };
    }
    case "stl":
      return plain(new STLLoader(manager).parse(exactBuffer(bytes)), true, true);
    case "ply":
      return plain(new PLYLoader(manager).parse(exactBuffer(bytes)), false);
    case "dae": {
      const collada = new ColladaLoader(manager).parse(textOf(bytes), "");
      if (!collada) throw new Error("This isn't a COLLADA file three.js can read.");
      return { object: collada.scene, clips: collada.scene.animations ?? [] };
    }
    case "3mf":
      return { object: new ThreeMFLoader(manager).parse(exactBuffer(bytes)), clips: [], zUp: true };
    case "usdz":
    case "usd":
    case "usda":
    case "usdc":
      return { object: new USDLoader(manager).parse(exactBuffer(bytes), ""), clips: [] };
    case "3ds":
      return { object: new TDSLoader(manager).parse(exactBuffer(bytes), ""), clips: [], zUp: true };
    case "wrl":
      return { object: new VRMLLoader(manager).parse(textOf(bytes), ""), clips: [] };
    default:
      throw new Error(`The viewer doesn't read .${format} files.`);
  }
}

function count(object: Object3D): { triangles: number; points: number } {
  let triangles = 0;
  let points = 0;
  object.traverse(node => {
    const geometry = (node as Mesh).geometry as BufferGeometry | undefined;
    const position = geometry?.getAttribute("position");
    if (!geometry || !position) return;
    if ((node as Points).isPoints) points += position.count;
    else if ((node as Mesh).isMesh) triangles += Math.floor((geometry.index?.count ?? position.count) / 3);
  });
  return { triangles, points };
}

const icons = {
  reset: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5",
  play: "M7 4.6v14.8a1 1 0 0 0 1.52.85l11.9-7.4a1 1 0 0 0 0-1.7L8.52 3.75A1 1 0 0 0 7 4.6z",
  pause: "M6 4h4v16H6zM14 4h4v16h-4z",
};

function icon(path: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
}

function button(label: string, path: string, onPress: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.title = label;
  element.setAttribute("aria-label", label);
  element.append(icon(path));
  element.addEventListener("click", onPress);
  bar.append(element);
  return element;
}

async function start(): Promise<void> {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ antialias: true });
  } catch {
    fail("This device can't draw 3D graphics here: WebGL is off or unavailable.");
    return;
  }
  const style = getComputedStyle(root);
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NeutralToneMapping;
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", `3D model ${root.dataset.name ?? ""}`.trim());
  document.body.prepend(canvas);
  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    status.textContent = "The model was put away to free graphics memory.";
    status.style.display = "flex";
    send({ t: "lost" });
  });

  const scene = new Scene();
  scene.background = new Color(style.getPropertyValue("--bg").trim() || "#808080");
  const environment = new PMREMGenerator(renderer);
  scene.environment = environment.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.9;
  environment.dispose();
  scene.add(new HemisphereLight(0xffffff, 0x202020, 0.3));
  const camera = new PerspectiveCamera(40, 1, 0.01, 1000);
  const key = new DirectionalLight(0xffffff, 0.8);
  key.position.set(-1, 1.5, 0.6);
  const fill = new DirectionalLight(0xffffff, 0.25);
  fill.position.set(1, -0.3, 0.4);
  camera.add(key, fill);
  scene.add(camera);

  const resize = () => {
    const width = Math.max(1, document.body.clientWidth);
    const height = Math.max(1, document.body.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  resize();
  new ResizeObserver(resize).observe(document.body);

  let bytes: Uint8Array;
  try {
    bytes = await main;
  } catch (error) {
    fail(error instanceof Error ? error.message : "The model couldn't be loaded.");
    return;
  }
  status.textContent = "Opening the model…";
  await new Promise(resolve => setTimeout(resolve, 0));
  let opened: Opened;
  try {
    opened = await open(bytes);
  } catch (error) {
    fail(`This model couldn't be opened: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  const { object, clips } = opened;
  const own: Object3D[] = [];
  object.traverse(node => { if ((node as { isLight?: boolean }).isLight || (node as { isCamera?: boolean }).isCamera) own.push(node); });
  for (const node of own) node.removeFromParent();
  if (opened.zUp) object.rotation.x = -Math.PI / 2;
  const pivot = new Group();
  pivot.add(object);
  scene.add(pivot);
  pivot.updateMatrixWorld(true);
  const box = new Box3().setFromObject(pivot, true);
  if (box.isEmpty() || !Number.isFinite(box.min.x) || !Number.isFinite(box.max.x)) {
    fail("This model has nothing to show.");
    return;
  }
  pivot.position.sub(box.getCenter(new Vector3()));
  const radius = Math.max(box.getSize(new Vector3()).length() / 2, 1e-6);
  camera.near = radius / 100;
  camera.far = radius * 100;
  camera.position.set(1, 0.6, 1).normalize().multiplyScalar(radius / Math.sin((camera.fov / 2) * Math.PI / 180) * 1.05);
  camera.updateProjectionMatrix();

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.enableZoom = false;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 1.5;
  controls.minDistance = radius * 0.05;
  controls.maxDistance = radius * 20;
  controls.target.set(0, 0, 0);
  controls.update();
  controls.saveState();
  const touch = matchMedia("(pointer: coarse)").matches;
  hintText = touch ? "Drag to turn · touch, then pinch to zoom" : "Drag to turn · click, then scroll to zoom";
  showHint();
  canvas.addEventListener("pointerdown", () => {
    controls.enableZoom = true;
    controls.autoRotate = false;
    hint.style.opacity = "0";
  });
  canvas.addEventListener("pointerleave", event => { if (event.pointerType === "mouse") controls.enableZoom = false; });

  let mixer: AnimationMixer | null = null;
  let action: AnimationAction | null = null;
  let playing = true;
  bar.style.display = "flex";
  button("Reset the view", icons.reset, () => {
    controls.reset();
    controls.autoRotate = false;
  });
  if (clips.length) {
    mixer = new AnimationMixer(object);
    action = mixer.clipAction(clips[0]!).play();
    const toggle = button("Pause the animation", icons.pause, () => {
      playing = !playing;
      toggle.replaceChildren(icon(playing ? icons.pause : icons.play));
      toggle.title = playing ? "Pause the animation" : "Play the animation";
      toggle.setAttribute("aria-label", toggle.title);
    });
    if (clips.length > 1) {
      const select = document.createElement("select");
      select.setAttribute("aria-label", "Animation");
      clips.forEach((clip, index) => select.add(new Option(clip.name || `Animation ${index + 1}`, String(index))));
      select.addEventListener("change", () => {
        action?.stop();
        action = mixer!.clipAction(clips[Number(select.value)]!).play();
      });
      bar.prepend(select);
    }
  }

  const stats = count(object);
  status.style.display = "none";
  send({ t: "loaded", triangles: stats.triangles, points: stats.points, animations: clips.length });
  const timer = new Timer();
  renderer.setAnimationLoop(time => {
    timer.update(time);
    const delta = timer.getDelta();
    if (mixer && playing) mixer.update(delta);
    controls.update(delta);
    renderer.render(scene, camera);
  });
}

void start();
