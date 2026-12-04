import {
  AmbientLight, CanvasTexture, DirectionalLight, DoubleSide, Mesh,
  MeshStandardMaterial, OrthographicCamera, PlaneGeometry, Scene, SRGBColorSpace, WebGLRenderer,
} from 'three';

// Rasterize the outgoing text only for the moving mesh. The actual OFD DOM stays selectable.
function capturePaper(sheet) {
  const canvas = document.createElement('canvas');
  const width = sheet.offsetWidth;
  const height = sheet.offsetHeight;
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext('2d');
  if (!ctx || !width || !height) return null;
  ctx.scale(2, 2);
  const paper = ctx.createLinearGradient(0, 0, width, height);
  paper.addColorStop(0, '#fffdf5');
  paper.addColorStop(1, '#efe5d0');
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = 'top';
  for (const segment of sheet.querySelectorAll('.seg')) {
    const style = getComputedStyle(segment);
    ctx.font = style.fontSize + ' ' + style.fontFamily;
    ctx.fillStyle = segment.style.color || '#38332a';
    for (const char of segment.querySelectorAll('.ch')) {
      ctx.fillText(char.textContent, segment.offsetLeft + char.offsetLeft, segment.offsetTop + char.offsetTop);
    }
  }
  return canvas;
}

/** A temporary cylindrical curl over the incoming DOM page. Returns its cancellation function. */
export function turnPaper(sheet, direction, onEnd) {
  const rect = sheet.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  const source = capturePaper(sheet);
  if (!source) return null;
  let renderer;
  try {
    renderer = new WebGLRenderer({ alpha: true, antialias: true });
  } catch {
    return null;
  }
  const width = rect.width;
  const height = rect.height;
  const overhang = Math.min(95, width * .22);
  const canvas = renderer.domElement;
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.setSize(width + overhang * 2, height + 18);
  canvas.className = 'webgl-page-turn';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.left = rect.left - overhang + 'px';
  canvas.style.top = rect.top - 9 + 'px';
  const scene = new Scene();
  const camera = new OrthographicCamera(-overhang, width + overhang, height + 9, -9, 1, 3000);
  camera.position.z = 1000;
  const texture = new CanvasTexture(source);
  texture.colorSpace = SRGBColorSpace;
  const geometry = new PlaneGeometry(width, height, 64, 6);
  geometry.translate(width / 2, height / 2, 0);
  const original = geometry.attributes.position.array.slice();
  const material = new MeshStandardMaterial({
    map: texture, color: '#f4e7cb', side: DoubleSide, roughness: .9, transparent: true,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh, new AmbientLight(0xfff4e0, 1.55));
  const light = new DirectionalLight(0xffecd0, 2.1);
  light.position.set(-width * .4, height, 380);
  scene.add(light);
  const shadow = document.createElement('div');
  shadow.className = 'webgl-page-shadow';
  Object.assign(shadow.style, { top: rect.top + 'px', height: height + 'px' });
  document.body.append(shadow, canvas);

  let frame = 0;
  let active = true;
  function finish() {
    if (!active) return;
    active = false;
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', finish);
    canvas.remove();
    shadow.remove();
    geometry.dispose();
    material.dispose();
    texture.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    onEnd();
  }
  window.addEventListener('resize', finish, { once: true });
  canvas.addEventListener('webglcontextlost', finish, { once: true });
  const start = performance.now();
  const radius = Math.max(13, width * .115);
  function draw(now) {
    const progress = Math.min(1, (now - start) / 710);
    const eased = progress * progress * (3 - 2 * progress);
    const crease = width * (1 - eased);
    const position = geometry.attributes.position;
    for (let i = 0; i < position.count; i++) {
      const sourceX = original[i * 3];
      const y = original[i * 3 + 1];
      const u = direction > 0 ? sourceX : width - sourceX;
      const bend = Math.max(0, u - crease);
      const theta = Math.min(Math.PI, bend / radius);
      const x = bend ? crease + radius * Math.sin(theta) - Math.max(0, bend - Math.PI * radius) : u;
      position.setXYZ(i, direction > 0 ? x : width - x, y, radius * (1 - Math.cos(theta)));
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    material.opacity = Math.min(1, (1 - progress) * 4.5);
    shadow.style.left = rect.left + (direction > 0 ? crease : width - crease) - 19 + 'px';
    shadow.style.opacity = String(Math.sin(progress * Math.PI) * .62);
    renderer.render(scene, camera);
    if (progress < 1) frame = requestAnimationFrame(draw);
    else finish();
  }
  draw(start);
  return finish;
}
