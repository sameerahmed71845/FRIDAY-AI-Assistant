/*
  Friday: 3D scenes (js/scene3d.js). WebGL through three.js (vendor/three.module.min.js, no internet needed).

  mountBackground(canvas, { variant })
      variant "hero"     smart-glasses model + a few floating shards + dust       (home page)
      variant "calm"     floating glass shards + dust                              (most pages)
      variant "minimal"  dust only                                                 (form-heavy pages)
  mountOrb(canvas, { button })
      The assistant orb. It listens to the page: document.body.dataset.mode (idle / listening /
      thinking / speaking), document.body.dataset.lock ("true" = no earbuds) and the --level
      CSS variable on the talk button (how loud you are right now).

  Anything that fails here is caught by layout.js, which falls back to the flat CSS look.
*/
import * as THREE from "../vendor/three.module.min.js";

const ICE = 0x7fd4ff;
const AMBER = 0xffb454;
const VIOLET = 0x8f7bff;
const MUTED = 0x8f9bc0;
const LOCKED = 0x4a5370;

const reducedMotion = () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
const rand = (a = 0, b = 1) => a + Math.random() * (b - a);

// ------------------------------------------------------------------ helpers
// A studio-like surround that glass and metal can reflect (built from plain shapes, no image files)
function makeEnvironment(renderer) {
    const env = new THREE.Scene();
    const geo = new THREE.SphereGeometry(30, 32, 16);
    const pos = geo.attributes.position;
    const colors = [];
    const top = new THREE.Color(0x24366f);
    const mid = new THREE.Color(0x0a1022);
    const bottom = new THREE.Color(0x03050b);
    for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i) / 30;
        const c = y > 0 ? mid.clone().lerp(top, y) : mid.clone().lerp(bottom, -y);
        colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    env.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));

    const softbox = (w, h, color, intensity, x, y, z) => {
        const m = new THREE.Mesh(
            new THREE.PlaneGeometry(w, h),
            new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide })
        );
        m.position.set(x, y, z);
        m.lookAt(0, 0, 0);
        env.add(m);
    };
    softbox(16, 7, 0xd6ecff, 7, -12, 13, 10); // cool key light, upper left
    softbox(9, 12, AMBER, 5, 20, 2, 6);       // warm rim light, right
    softbox(14, 6, VIOLET, 4, 0, -7, -20);    // violet glow behind
    softbox(10, 3, 0xffffff, 5, 6, 14, -4);   // top strip

    const pmrem = new THREE.PMREMGenerator(renderer);
    const texture = pmrem.fromScene(env, 0.03).texture;
    pmrem.dispose();
    return texture;
}

// a soft round dot for particles
function makeDotTexture() {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const ctx = c.getContext("2d");
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.35, "rgba(255,255,255,0.55)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function roundedRect(w, h, r) {
    const s = new THREE.Shape();
    const x = -w / 2, y = -h / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r);
    s.quadraticCurveTo(x, y, x + r, y);
    return s;
}
function ringShape(w, h, r, thickness) {
    const outer = roundedRect(w, h, r);
    outer.holes.push(roundedRect(w - 2 * thickness, h - 2 * thickness, Math.max(r - thickness, 0.05)));
    return outer;
}

// ------------------------------------------------------------ smart glasses
function buildGlasses() {
    const g = new THREE.Group();
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x131a38, metalness: 0.8, roughness: 0.24, envMapIntensity: 1.5 });
    const lensMat = new THREE.MeshPhysicalMaterial({
        color: 0x1d6a9c, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.46, clearcoat: 1, clearcoatRoughness: 0.04,
        envMapIntensity: 2.6, side: THREE.DoubleSide, depthWrite: false,
    });
    const iceMat = new THREE.MeshBasicMaterial({ color: ICE, toneMapped: false });
    const stripMat = new THREE.MeshBasicMaterial({ color: ICE, toneMapped: false });
    const micMat = new THREE.MeshBasicMaterial({ color: AMBER, toneMapped: false });
    const podMat = new THREE.MeshStandardMaterial({ color: 0x0a0e22, metalness: 0.6, roughness: 0.35, emissive: 0x1d5f88, emissiveIntensity: 0.9 });

    const W = 1.55, H = 1.05, R = 0.42, T = 0.1, D = 0.15;
    const frameGeo = new THREE.ExtrudeGeometry(ringShape(W, H, R, T), {
        depth: D, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.02, bevelSegments: 3, curveSegments: 28,
    });
    frameGeo.translate(0, 0, -D / 2);
    const lensGeo = new THREE.ShapeGeometry(roundedRect(W - 2 * T + 0.03, H - 2 * T + 0.03, R - T), 28);
    const outlineGeo = new THREE.ExtrudeGeometry(ringShape(W + 0.035, H + 0.035, R + 0.018, 0.03), {
        depth: 0.02, bevelEnabled: false, curveSegments: 28,
    });
    outlineGeo.translate(0, 0, D / 2 + 0.03);

    for (const s of [-1, 1]) {
        const x = s * 1.0;
        const frame = new THREE.Mesh(frameGeo, frameMat);
        frame.position.x = x;
        const lens = new THREE.Mesh(lensGeo, lensMat);
        lens.position.set(x, 0, 0.01);
        lens.renderOrder = 2;
        const outline = new THREE.Mesh(outlineGeo, iceMat);
        outline.position.x = x;
        g.add(frame, lens, outline);
    }

    // bridge over the nose
    const bridgeCurve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(-0.32, 0.14, 0), new THREE.Vector3(0, 0.4, 0.04), new THREE.Vector3(0.32, 0.14, 0)
    );
    g.add(new THREE.Mesh(new THREE.TubeGeometry(bridgeCurve, 24, 0.046, 10, false), frameMat));

    // microphone dot
    const mic = new THREE.Mesh(new THREE.SphereGeometry(0.034, 16, 12), micMat);
    mic.position.set(0, 0.31, 0.08);
    g.add(mic);

    const strips = [];
    const ripples = [];
    for (const s of [-1, 1]) {
        const armX = s * (1.0 + W / 2 - 0.02);
        const hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, 0.22, 16), frameMat);
        hinge.position.set(armX, 0.18, -0.02);
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.15, 2.2), frameMat);
        arm.position.set(armX + s * 0.03, 0.18, -1.12);
        arm.rotation.y = s * 0.035;
        const hook = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.13, 0.75), frameMat);
        hook.position.set(armX + s * 0.075, 0.0, -2.38);
        hook.rotation.set(0.55, s * 0.035, 0);

        // speaker pod on the inside of the arm, glowing strip on the outside
        const pod = new THREE.Mesh(new THREE.CapsuleGeometry(0.066, 0.62, 6, 14), podMat);
        pod.rotation.x = Math.PI / 2;
        pod.position.set(armX - s * 0.07, 0.17, -1.0);
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.05, 0.95), stripMat.clone());
        strip.position.set(armX + s * 0.082, 0.185, -1.05);
        strip.rotation.y = s * 0.035;
        strips.push(strip);
        g.add(hinge, arm, hook, pod, strip);

        // sound ripples travelling from the speaker toward the ear
        for (let k = 0; k < 3; k++) {
            const ring = new THREE.Mesh(
                new THREE.RingGeometry(0.1, 0.128, 48),
                new THREE.MeshBasicMaterial({ color: ICE, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, toneMapped: false })
            );
            ring.rotation.y = Math.PI / 2;
            ring.position.set(armX - s * 0.12, 0.17, -1.0);
            ring.userData = { s, k, baseX: armX - s * 0.12 };
            ripples.push(ring);
            g.add(ring);
        }
    }
    return { group: g, strips, ripples };
}

// ---------------------------------------------------------------- background
export function mountBackground(canvas, { variant = "calm" } = {}) {
    const reduce = reducedMotion();
    const small = window.innerWidth < 700;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x070a16, 0.034);
    scene.environment = makeEnvironment(renderer);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
    camera.position.set(0, 0, 7.5);

    scene.add(new THREE.AmbientLight(0x6f82c8, 0.6));
    const key = new THREE.PointLight(0x9fdcff, 70, 40, 2);
    key.position.set(-4, 3, 5);
    const rim = new THREE.PointLight(AMBER, 55, 40, 2);
    rim.position.set(5, -2, 3);
    scene.add(key, rim);

    // dust
    const dustCount = variant === "minimal" ? (small ? 280 : 560) : small ? 480 : 1000;
    const dustPos = new Float32Array(dustCount * 3);
    const dustCol = new Float32Array(dustCount * 3);
    const palette = [0xcfe9ff, 0xcfe9ff, ICE, ICE, AMBER, VIOLET].map((h) => new THREE.Color(h));
    for (let i = 0; i < dustCount; i++) {
        dustPos.set([rand(-15, 15), rand(-9, 9), rand(-14, 4)], i * 3);
        const c = palette[Math.floor(Math.random() * palette.length)];
        dustCol.set([c.r, c.g, c.b], i * 3);
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
    dustGeo.setAttribute("color", new THREE.BufferAttribute(dustCol, 3));
    const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
        size: 0.1, map: makeDotTexture(), vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false,
        blending: THREE.AdditiveBlending, sizeAttenuation: true,
    }));
    scene.add(dust);

    // floating glass shards (kept toward the edges so they never sit behind the text)
    const shards = [];
    const shardCount = variant === "minimal" ? 0 : small ? 2 : variant === "hero" ? 4 : 4;
    const tints = [0x2b4f87, 0x6a4bd8, 0x1f7a96, 0xb9741a];
    const heroSlots = [[-7.6, 3.0, -6], [6.9, 3.3, -7], [7.6, -3.1, -5], [-8.2, -3.9, -9], [2.2, -3.8, -9]];
    for (let i = 0; i < shardCount; i++) {
        const size = variant === "hero" ? rand(0.4, 0.8) : rand(0.4, 0.95);
        const geo = i % 3 === 0 ? new THREE.OctahedronGeometry(size, 0) : new THREE.IcosahedronGeometry(size, 0);
        const mesh = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({
            color: tints[i % tints.length], metalness: 0.2, roughness: 0.12, transparent: true, opacity: variant === "hero" ? 0.5 : 0.38, clearcoat: 1,
            clearcoatRoughness: 0.1, envMapIntensity: 1.8, flatShading: true,
        }));
        mesh.add(new THREE.LineSegments(
            new THREE.EdgesGeometry(geo),
            new THREE.LineBasicMaterial({ color: i % 2 ? ICE : AMBER, transparent: true, opacity: 0.5 })
        ));
        if (variant === "hero") {
            mesh.position.set(...heroSlots[i % heroSlots.length]);
        } else {
            const side = i % 2 ? 1 : -1;
            mesh.position.set(side * rand(6.2, 10), (i % 2 ? 1 : -1) * rand(1.8, 4.2), rand(-10, -5));
        }
        mesh.userData = { spin: new THREE.Vector3(rand(-0.25, 0.25), rand(-0.3, 0.3), rand(-0.15, 0.15)), bob: rand(0, 6.28), speed: rand(0.25, 0.6), baseY: mesh.position.y };
        shards.push(mesh);
        scene.add(mesh);
    }

    // the smart glasses (home page)
    let glasses = null;
    if (variant === "hero") {
        glasses = buildGlasses();
        scene.add(glasses.group);
    }

    const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
    window.addEventListener("pointermove", (e) => {
        pointer.tx = (e.clientX / window.innerWidth - 0.5) * 2;
        pointer.ty = (e.clientY / window.innerHeight - 0.5) * 2;
    }, { passive: true });
    let scrollY = window.scrollY;
    window.addEventListener("scroll", () => { scrollY = window.scrollY; }, { passive: true });

    let glassesBaseY = 0;
    function layout() {
        if (!glasses) return;
        const visH = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.position.z;
        const visW = visH * camera.aspect;
        if (camera.aspect < 0.95) {            // phone, portrait: glasses sit low, text sits above
            glasses.group.scale.setScalar(Math.min(0.95, visW / 4.7));
            glasses.group.position.set(0, -visH * 0.3, 0);
        } else {                               // desktop: glasses on the right half
            glasses.group.scale.setScalar(Math.min(0.9, visH / 6.1));
            glasses.group.position.set(visW * 0.18, -0.1, 0);
        }
        glassesBaseY = glasses.group.position.y;
    }
    function resize() {
        const w = window.innerWidth, h = window.innerHeight;
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        layout();
        if (reduce) draw(0);
    }

    const lookTarget = new THREE.Vector3();
    function draw(t) {
        pointer.x += (pointer.tx - pointer.x) * 0.05;
        pointer.y += (pointer.ty - pointer.y) * 0.05;
        camera.position.x = pointer.x * 0.4;
        camera.position.y = -pointer.y * 0.25 - scrollY * 0.0016;
        camera.lookAt(lookTarget);
        dust.rotation.y = t * 0.012;
        dust.rotation.x = Math.sin(t * 0.05) * 0.03;
        for (const m of shards) {
            const u = m.userData;
            m.rotation.x += u.spin.x * 0.01;
            m.rotation.y += u.spin.y * 0.01;
            m.rotation.z += u.spin.z * 0.01;
            m.position.y = u.baseY + Math.sin(t * u.speed + u.bob) * 0.35;
        }
        if (glasses) {
            const g = glasses.group;
            g.rotation.set(0.12 + pointer.y * 0.14 + Math.sin(t * 0.7) * 0.03, -0.82 + Math.sin(t * 0.45) * 0.3 + pointer.x * 0.38, Math.sin(t * 0.4) * 0.02);
            g.position.y = glassesBaseY + Math.sin(t * 0.9) * 0.09 - scrollY * 0.0009;
            for (const r of glasses.ripples) {
                const { s, k, baseX } = r.userData;
                const phase = (t * 0.45 + k / 3) % 1;
                r.scale.setScalar(1 + phase * 5);
                r.material.opacity = (1 - phase) * 0.5;
                r.position.x = baseX - s * phase * 0.9;
            }
            const glow = 0.8 + 0.5 * Math.sin(t * 3);
            for (const st of glasses.strips) st.material.color.setHex(ICE).multiplyScalar(glow);
        }
        renderer.render(scene, camera);
    }

    resize();
    window.addEventListener("resize", resize);
    let raf = 0;
    if (reduce) {
        draw(0);
    } else {
        const start = performance.now();
        const loop = (now) => { draw((now - start) / 1000); raf = requestAnimationFrame(loop); };
        raf = requestAnimationFrame(loop);
    }
    window.addEventListener("pagehide", () => { cancelAnimationFrame(raf); renderer.dispose(); });
    return { renderer, scene, camera };
}

// ----------------------------------------------------------------------- orb
const ORB_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uLevel;
  uniform float uPulse;
  varying vec3 vNormal;
  varying vec3 vView;
  varying float vNoise;
  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i + vec3(0, 0, 0)), hash(i + vec3(1, 0, 0)), f.x),
                   mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x),
                   mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  void main() {
    float n = noise(position * 1.8 + vec3(0.0, uTime * 0.6, uTime * 0.3));
    float n2 = noise(position * 3.6 - vec3(uTime * 0.8));
    float disp = (n * 0.7 + n2 * 0.3 - 0.5) * (0.07 + uLevel * 0.36 + uPulse * 0.1);
    vec3 p = position + normal * disp;
    vNoise = n;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vView = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;
const ORB_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uLevel;
  uniform float uDim;
  varying vec3 vNormal;
  varying vec3 vView;
  varying float vNoise;
  void main() {
    float facing = clamp(dot(normalize(vNormal), normalize(vView)), 0.0, 1.0);
    float fres = pow(1.0 - facing, 2.2);
    float topLight = 0.65 + 0.35 * (vNormal.y * 0.5 + 0.5);
    vec3 base = uColor * (0.08 + 0.3 * vNoise) * topLight;
    vec3 glow = uColor * (fres * 2.6 + uLevel * 0.7);
    vec3 col = (base + glow) * uDim;
    col += vec3(1.0) * pow(facing, 8.0) * 0.05 * uDim;
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function mountOrb(canvas, { button } = {}) {
    const reduce = reducedMotion();
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());

    const scene = new THREE.Scene();
    scene.environment = makeEnvironment(renderer);
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    camera.position.set(0, 0, 6.2);
    scene.add(new THREE.AmbientLight(0x6f82c8, 0.5));
    const light = new THREE.PointLight(0xffffff, 40, 30, 2);
    light.position.set(-3, 3, 5);
    scene.add(light);

    const color = new THREE.Color(MUTED);
    const uniforms = {
        uTime: { value: 0 },
        uLevel: { value: 0 },
        uPulse: { value: 0 },
        uDim: { value: 1 },
        uColor: { value: color },
    };
    const core = new THREE.Mesh(
        new THREE.IcosahedronGeometry(1, 6),
        new THREE.ShaderMaterial({ uniforms, vertexShader: ORB_VERT, fragmentShader: ORB_FRAG })
    );
    const shell = new THREE.Mesh(
        new THREE.SphereGeometry(1.22, 48, 32),
        new THREE.MeshPhysicalMaterial({
            color: 0xbfe6ff, transparent: true, opacity: 0.06, roughness: 0.04, metalness: 0, clearcoat: 1,
            envMapIntensity: 1.1, depthWrite: false,
        })
    );
    const ringMat = new THREE.MeshBasicMaterial({ color: MUTED, transparent: true, opacity: 0.7, toneMapped: false });
    const ringA = new THREE.Mesh(new THREE.TorusGeometry(1.75, 0.012, 8, 160), ringMat);
    const ringB = new THREE.Mesh(new THREE.TorusGeometry(2.02, 0.009, 8, 160), ringMat);
    ringA.rotation.set(1.2, 0.2, 0);
    ringB.rotation.set(0.35, 1.1, 0);

    const motes = 140;
    const motePos = new Float32Array(motes * 3);
    for (let i = 0; i < motes; i++) {
        const r = rand(1.5, 2.7), th = rand(0, Math.PI * 2), ph = Math.acos(rand(-1, 1));
        motePos.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph), r * Math.sin(ph) * Math.sin(th)], i * 3);
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
    const moteMat = new THREE.PointsMaterial({ size: 0.07, map: makeDotTexture(), color: MUTED, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending });
    const cloud = new THREE.Points(moteGeo, moteMat);
    scene.add(core, shell, ringA, ringB, cloud);

    const targets = { idle: new THREE.Color(MUTED), listening: new THREE.Color(AMBER), busy: new THREE.Color(ICE), locked: new THREE.Color(LOCKED) };
    let level = 0;
    let dim = 1;
    let spin = 0;

    function resize() {
        const size = Math.max(120, canvas.clientWidth || 300);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(size, size, false);
        camera.aspect = 1;
        camera.updateProjectionMatrix();
    }
    if (window.ResizeObserver) new ResizeObserver(resize).observe(canvas);
    window.addEventListener("resize", resize);
    resize();

    function draw(t) {
        const mode = document.body.dataset.mode || "idle";
        const locked = document.body.dataset.lock === "true";
        const target = locked ? targets.locked : mode === "listening" ? targets.listening : mode === "thinking" || mode === "speaking" ? targets.busy : targets.idle;
        color.lerp(target, 0.09);
        ringMat.color.copy(color);
        moteMat.color.copy(color);

        const raw = button ? parseFloat(button.style.getPropertyValue("--level")) || 0 : 0;
        level += (raw - level) * 0.28;
        const pulse = mode === "speaking" ? 0.5 + 0.5 * Math.sin(t * 4.6) : mode === "thinking" ? 0.55 : 0;
        dim += ((locked ? 0.32 : 1) - dim) * 0.1;
        spin += (mode === "thinking" ? 2.6 : 0.5) * 0.016;

        uniforms.uTime.value = t;
        uniforms.uLevel.value = level;
        uniforms.uPulse.value = pulse;
        uniforms.uDim.value = dim;

        const s = 1 + level * 0.14 + pulse * 0.06;
        core.scale.setScalar(s);
        core.rotation.y = t * 0.25;
        shell.scale.setScalar(s * (1 + Math.sin(t * 1.3) * 0.01));
        ringA.rotation.z = spin;
        ringB.rotation.z = -spin * 0.7;
        ringA.scale.setScalar(1 + level * 0.12);
        ringB.scale.setScalar(1 + level * 0.18);
        cloud.rotation.y = t * 0.08 + spin * 0.15;
        cloud.rotation.x = Math.sin(t * 0.2) * 0.1;
        renderer.render(scene, camera);
    }

    let raf = 0;
    const start = performance.now();
    const loop = (now) => { draw(reduce ? 0 : (now - start) / 1000); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    window.addEventListener("pagehide", () => { cancelAnimationFrame(raf); renderer.dispose(); });
    return { renderer };
}