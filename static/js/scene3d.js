/*
  Friday: 3D scenes (js/scene3d.js). WebGL through three.js (js/three.module.min.js, no internet needed).

  mountBackground(canvas, { variant })
      variant "hero"     rotating 3D smart-glasses model + floating shards + dust  (home page)
      variant "calm"     floating glass shards + dust                               (most pages)
      variant "minimal"  dust only                                                  (assistant/form pages)
  mountOrb(canvas, { button })
      3D Atomic & Molecular Dot Orb for the Assistant page.
      Reacts to body[data-mode] (idle / listening / thinking / speaking) and --level on #talk.
*/
import * as THREE from "./three.module.min.js";

const ICE = 0x7fd4ff;
const AMBER = 0xffb454;
const VIOLET = 0x8f7bff;
const MUTED = 0x8f9bc0;
const LOCKED = 0x4a5370;

const reducedMotion = () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
const rand = (a = 0, b = 1) => a + Math.random() * (b - a);

// ------------------------------------------------------------------ helpers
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
    softbox(16, 7, 0xd6ecff, 7, -12, 13, 10);
    softbox(9, 12, AMBER, 5, 20, 2, 6);
    softbox(14, 6, VIOLET, 4, 0, -7, -20);
    softbox(10, 3, 0xffffff, 5, 6, 14, -4);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const texture = pmrem.fromScene(env, 0.03).texture;
    pmrem.dispose();
    return texture;
}

function makeDotTexture() {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const ctx = c.getContext("2d");
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.35, "rgba(255,255,255,0.65)");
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
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x131a38, metalness: 0.85, roughness: 0.2, envMapIntensity: 1.7 });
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

    const bridgeCurve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(-0.32, 0.14, 0), new THREE.Vector3(0, 0.4, 0.04), new THREE.Vector3(0.32, 0.14, 0)
    );
    g.add(new THREE.Mesh(new THREE.TubeGeometry(bridgeCurve, 24, 0.046, 10, false), frameMat));

    const mic = new THREE.Mesh(new THREE.SphereGeometry(0.036, 16, 12), micMat);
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

        const pod = new THREE.Mesh(new THREE.CapsuleGeometry(0.066, 0.62, 6, 14), podMat);
        pod.rotation.x = Math.PI / 2;
        pod.position.set(armX - s * 0.07, 0.17, -1.0);
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.05, 0.95), stripMat.clone());
        strip.position.set(armX + s * 0.082, 0.185, -1.05);
        strip.rotation.y = s * 0.035;
        strips.push(strip);
        g.add(hinge, arm, hook, pod, strip);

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
    renderer.toneMappingExposure = 1.15;
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x070a16, 0.034);
    scene.environment = makeEnvironment(renderer);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
    camera.position.set(0, 0, 7.5);

    scene.add(new THREE.AmbientLight(0x6f82c8, 0.7));
    const key = new THREE.PointLight(0x9fdcff, 75, 40, 2);
    key.position.set(-4, 3, 5);
    const rim = new THREE.PointLight(AMBER, 55, 40, 2);
    rim.position.set(5, -2, 3);
    scene.add(key, rim);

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

    const shards = [];
    const shardCount = variant === "minimal" ? 0 : small ? 2 : 4;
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
        if (camera.aspect < 0.95) {
            glasses.group.scale.setScalar(Math.min(0.95, visW / 4.7));
            glasses.group.position.set(0, -visH * 0.28, 0);
        } else {
            glasses.group.scale.setScalar(Math.min(0.95, visH / 5.8));
            glasses.group.position.set(visW * 0.2, -0.05, 0);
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
            // Smooth continuous 3D showcase rotation + subtle tilt toward pointer
            g.rotation.set(
                0.14 + pointer.y * 0.18 + Math.sin(t * 0.7) * 0.04,
                t * 0.45 + pointer.x * 0.45,
                Math.sin(t * 0.5) * 0.04
            );
            g.position.y = glassesBaseY + Math.sin(t * 0.9) * 0.1 - scrollY * 0.0009;
            for (const r of glasses.ripples) {
                const { s, k, baseX } = r.userData;
                const phase = (t * 0.45 + k / 3) % 1;
                r.scale.setScalar(1 + phase * 5);
                r.material.opacity = (1 - phase) * 0.55;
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
// 3D Atomic & Molecular Dot Animation (circles of dots, atoms & molecules)
export function mountOrb(canvas, { button } = {}) {
    const reduce = reducedMotion();
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2;
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 50);
    camera.position.set(0, 0, 6.2);

    const dotTex = makeDotTexture();
    const color = new THREE.Color(ICE);
    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    // 1) Central Molecular Nucleus Sphere (Fibonacci dot shell + molecular bonds)
    const nucCount = 190;
    const nucBase = new Float32Array(nucCount * 3);
    const nucPos = new Float32Array(nucCount * 3);
    const golden = Math.PI * (3 - Math.sqrt(5));
    const nucPts = [];
    for (let i = 0; i < nucCount; i++) {
        const y = 1 - (i / (nucCount - 1)) * 2;
        const r = Math.sqrt(Math.max(0, 1 - y * y));
        const th = golden * i;
        const rad = 0.85 + (i % 3) * 0.08;
        const x = Math.cos(th) * r * rad;
        const py = y * rad;
        const z = Math.sin(th) * r * rad;
        nucBase.set([x, py, z], i * 3);
        nucPos.set([x, py, z], i * 3);
        nucPts.push(new THREE.Vector3(x, py, z));
    }
    const nucGeo = new THREE.BufferGeometry();
    nucGeo.setAttribute("position", new THREE.BufferAttribute(nucPos, 3));
    const nucMat = new THREE.PointsMaterial({
        size: 0.13, map: dotTex, color: ICE, transparent: true, opacity: 0.95,
        depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const nucleus = new THREE.Points(nucGeo, nucMat);
    rootGroup.add(nucleus);

    // Molecular bond lattice connecting nearby atoms in the core
    const bondVerts = [];
    for (let i = 0; i < nucPts.length; i += 2) {
        for (let j = i + 1; j < nucPts.length; j += 2) {
            if (nucPts[i].distanceTo(nucPts[j]) < 0.42) {
                bondVerts.push(nucPts[i].x, nucPts[i].y, nucPts[i].z, nucPts[j].x, nucPts[j].y, nucPts[j].z);
            }
        }
    }
    const bondGeo = new THREE.BufferGeometry();
    bondGeo.setAttribute("position", new THREE.Float32BufferAttribute(bondVerts, 3));
    const bondMat = new THREE.LineBasicMaterial({ color: ICE, transparent: true, opacity: 0.24, blending: THREE.AdditiveBlending });
    const bonds = new THREE.LineSegments(bondGeo, bondMat);
    rootGroup.add(bonds);

    // 2) Concentric / Tilted Atomic Orbital Rings Made of Dots + Orbiting Electron Atoms
    function makeDotRing(radius, count, dotSize, tiltX, tiltY, tiltZ, atomColorHex) {
        const group = new THREE.Group();
        group.rotation.set(tiltX, tiltY, tiltZ);

        const pos = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
            const a = (i / count) * Math.PI * 2;
            pos.set([Math.cos(a) * radius, Math.sin(a) * radius, 0], i * 3);
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        const mat = new THREE.PointsMaterial({
            size: dotSize, map: dotTex, color: ICE, transparent: true, opacity: 0.8,
            depthWrite: false, blending: THREE.AdditiveBlending,
        });
        const ringDots = new THREE.Points(geo, mat);
        group.add(ringDots);

        // Two glowing "atom" spheres orbiting on this ring
        const atoms = [];
        for (let e = 0; e < 2; e++) {
            const atom = new THREE.Mesh(
                new THREE.SphereGeometry(0.065, 12, 12),
                new THREE.MeshBasicMaterial({ color: atomColorHex, toneMapped: false })
            );
            atom.userData = { angle: e * Math.PI, radius };
            atoms.push(atom);
            group.add(atom);
        }
        rootGroup.add(group);
        return { group, mat, atoms, radius };
    }

    const orbits = [
        makeDotRing(1.32, 68, 0.085, 1.15, 0.25, 0.1, ICE),
        makeDotRing(1.62, 84, 0.075, -0.85, 0.95, 0.3, AMBER),
        makeDotRing(1.92, 96, 0.068, 0.35, -0.7, 1.1, VIOLET),
    ];

    // 3) Outer floating molecular motes
    const motes = 120;
    const motePos = new Float32Array(motes * 3);
    for (let i = 0; i < motes; i++) {
        const r = rand(1.3, 2.35), th = rand(0, Math.PI * 2), ph = Math.acos(rand(-1, 1));
        motePos.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph), r * Math.sin(ph) * Math.sin(th)], i * 3);
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
    const moteMat = new THREE.PointsMaterial({
        size: 0.075, map: dotTex, color: ICE, transparent: true, opacity: 0.75,
        depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const cloud = new THREE.Points(moteGeo, moteMat);
    rootGroup.add(cloud);

    const targets = {
        idle: new THREE.Color(ICE),
        listening: new THREE.Color(AMBER),
        thinking: new THREE.Color(VIOLET),
        speaking: new THREE.Color(0x6ee7b7),
        locked: new THREE.Color(LOCKED),
    };
    let level = 0;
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
        const target = locked ? targets.locked : (targets[mode] || targets.idle);
        color.lerp(target, 0.09);

        nucMat.color.copy(color);
        bondMat.color.copy(color);
        moteMat.color.copy(color);

        const raw = button ? parseFloat(button.style.getPropertyValue("--level")) || 0 : 0;
        level += (raw - level) * 0.28;
        const speedMult = mode === "thinking" ? 2.8 : mode === "listening" ? 1.8 : mode === "speaking" ? 1.5 : 0.75;
        spin += speedMult * 0.016;

        // Animate molecular nucleus dots breathing & reacting to voice level
        const posAttr = nucGeo.attributes.position;
        const speakWave = mode === "speaking" ? 0.14 * Math.sin(t * 5.2) : 0;
        for (let i = 0; i < nucCount; i++) {
            const bx = nucBase[i * 3];
            const by = nucBase[i * 3 + 1];
            const bz = nucBase[i * 3 + 2];
            const ripple = 1 + level * 0.34 + speakWave + 0.06 * Math.sin(t * 2.4 + i * 0.35);
            posAttr.setXYZ(i, bx * ripple, by * ripple, bz * ripple);
        }
        posAttr.needsUpdate = true;

        const coreScale = 1 + level * 0.12;
        nucleus.rotation.y = t * 0.35;
        nucleus.rotation.x = Math.sin(t * 0.25) * 0.2;
        bonds.rotation.copy(nucleus.rotation);
        bonds.scale.setScalar(coreScale + speakWave * 0.5);

        // Animate each atomic dot ring + orbiting electrons
        orbits.forEach((orb, idx) => {
            orb.mat.color.copy(color);
            const dir = idx % 2 === 0 ? 1 : -1;
            orb.group.rotation.z = spin * dir * (0.9 + idx * 0.25);
            orb.group.rotation.x += 0.0025 * speedMult * dir;
            const ringScale = 1 + level * (0.14 + idx * 0.05) + (mode === "speaking" ? 0.05 * Math.sin(t * 4 + idx) : 0);
            orb.group.scale.setScalar(ringScale);
            for (const atom of orb.atoms) {
                atom.userData.angle += 0.028 * speedMult * (idx + 1) * 0.6;
                const a = atom.userData.angle;
                atom.position.set(Math.cos(a) * orb.radius, Math.sin(a) * orb.radius, 0);
            }
        });

        cloud.rotation.y = -t * 0.14;
        cloud.rotation.x = Math.sin(t * 0.2) * 0.12;
        renderer.render(scene, camera);
    }

    let raf = 0;
    const start = performance.now();
    const loop = (now) => { draw(reduce ? 0 : (now - start) / 1000); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    window.addEventListener("pagehide", () => { cancelAnimationFrame(raf); renderer.dispose(); });
    return { renderer };
}
