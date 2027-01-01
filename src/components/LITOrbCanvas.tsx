import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';

interface LITOrbCanvasProps {
  className?: string;
  interactive?: boolean;
  isHero?: boolean;
  pulseTrigger?: number;
}

interface NeuralNode {
  hero: THREE.Vector3;
  dissolved: THREE.Vector3;
  tier: 0 | 1 | 2;
  phase: number;
  size: number;
  colorMix: number; // 0 = blush rose-quartz, 1 = champagne gold
}

/** Deterministic seeded PRNG so the constellation topology stays balanced every load. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createMicroStarTexture(): THREE.CanvasTexture {
  const size = 32;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0.0, 'rgba(255, 250, 244, 1.0)');
    g.addColorStop(0.32, 'rgba(255, 206, 224, 0.55)');
    g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a deterministic 3-shell spherical AI neural topology:
 * - Shell 0 (26): Golden Nucleus
 * - Shell 1 (64): Inner Cortex
 * - Shell 2 (95): Outer Neural Membrane
 * Total: 185 star-neurons + ~500 organically curved Bezier synaptic filaments.
 */
function buildNeuralTopology(): {
  nodes: NeuralNode[];
  edges: Array<{ a: number; b: number; bowHero: THREE.Vector3; bowDissolved: THREE.Vector3; phase: number; speed: number }>;
} {
  const rand = mulberry32(20261230);
  const nodes: NeuralNode[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  const addShell = (
    count: number,
    rMin: number,
    rMax: number,
    tier: 0 | 1 | 2,
    sizeMin: number,
    sizeMax: number,
    goldBias: number
  ) => {
    for (let i = 0; i < count; i++) {
      const yBase = 1 - ((i + 0.5) / count) * 2;
      const radiusAtY = Math.sqrt(Math.max(0, 1 - yBase * yBase));
      const theta = goldenAngle * i + (rand() - 0.5) * 0.28;

      const dir = new THREE.Vector3(
        Math.cos(theta) * radiusAtY + (rand() - 0.5) * 0.14,
        yBase + (rand() - 0.5) * 0.14,
        Math.sin(theta) * radiusAtY + (rand() - 0.5) * 0.14
      ).normalize();

      const r = rMin + rand() * (rMax - rMin);
      const hero = dir.clone().multiplyScalar(r);

      // Perimeter-biased exploded constellation spanning ultrawide monitors evenly
      const spreadAngle = theta + (rand() - 0.5) * 0.9 + (2 - tier) * 0.6;
      let spreadX = Math.cos(spreadAngle) * (1.6 + rand() * 3.8);
      let spreadY = yBase * 1.65 + (rand() - 0.5) * 1.8;
      const spreadZ = -0.4 + (rand() - 0.5) * 1.8;
      const planarDist = Math.hypot(spreadX, spreadY);
      if (planarDist < 1.15) {
        const push = 1.38 / Math.max(planarDist, 0.25);
        spreadX *= push;
        spreadY *= push;
      }
      const dissolved = new THREE.Vector3(
        THREE.MathUtils.clamp(spreadX, -5.4, 5.4),
        THREE.MathUtils.clamp(spreadY, -2.8, 2.8),
        THREE.MathUtils.clamp(spreadZ, -1.8, 0.8)
      );

      nodes.push({
        hero,
        dissolved,
        tier,
        phase: rand() * Math.PI * 2,
        size: sizeMin + rand() * (sizeMax - sizeMin),
        colorMix: THREE.MathUtils.clamp(goldBias + (rand() - 0.5) * 0.55, 0, 1),
      });
    }
  };

  addShell(26, 0.14, 0.32, 0, 1.15, 1.50, 0.82); // Golden Nucleus
  addShell(64, 0.38, 0.58, 1, 0.86, 1.28, 0.48); // Inner Cortex
  addShell(95, 0.64, 0.78, 2, 0.72, 1.20, 0.36); // Outer Neural Membrane

  const edges: Array<{
    a: number;
    b: number;
    bowHero: THREE.Vector3;
    bowDissolved: THREE.Vector3;
    phase: number;
    speed: number;
  }> = [];
  const edgeSet = new Set<string>();

  const tryAddEdge = (a: number, b: number) => {
    if (a === b) return;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = `${lo}:${hi}`;
    if (edgeSet.has(key)) return;
    edgeSet.add(key);

    const pA = nodes[a].hero;
    const pB = nodes[b].hero;
    const midH = pA.clone().add(pB).multiplyScalar(0.5);
    const crossH = new THREE.Vector3().crossVectors(pA, pB);
    const bowDirH = crossH.addScaledVector(midH, 0.45);
    if (bowDirH.lengthSq() < 1e-5) bowDirH.set(0, 1, 0);
    bowDirH.normalize();
    const bowHero = midH.addScaledVector(bowDirH, 0.05 + rand() * 0.05);
    if (bowHero.length() > 0.82) bowHero.setLength(0.82);

    const dA = nodes[a].dissolved;
    const dB = nodes[b].dissolved;
    const midD = dA.clone().add(dB).multiplyScalar(0.5);
    const crossD = new THREE.Vector3().crossVectors(dA, dB);
    if (crossD.lengthSq() < 1e-5) crossD.set(0, 0, 1);
    crossD.normalize();
    const bowDissolved = midD.addScaledVector(crossD, 0.14 + rand() * 0.22);

    edges.push({
      a,
      b,
      bowHero,
      bowDissolved,
      phase: rand(),
      speed: 0.20 + rand() * 0.24,
    });
  };

  for (let i = 0; i < nodes.length; i++) {
    const candidates: Array<{ j: number; dist: number }> = [];
    for (let j = 0; j < nodes.length; j++) {
      if (i === j) continue;
      const dist = nodes[i].hero.distanceTo(nodes[j].hero);
      if (dist < 0.43) candidates.push({ j, dist });
    }
    candidates.sort((x, y) => x.dist - y.dist);
    const limit = nodes[i].tier === 0 ? 3 : 2 + (rand() > 0.45 ? 1 : 0);
    for (let k = 0; k < Math.min(limit, candidates.length); k++) {
      tryAddEdge(i, candidates[k].j);
    }
  }

  const addBridges = (fromTier: 0 | 1, toTier: 1 | 2, perNode: number) => {
    const targets = nodes
      .map((n, idx) => ({ n, idx }))
      .filter(item => item.n.tier === toTier);
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].tier !== fromTier) continue;
      const sorted = targets
        .map(t => ({ j: t.idx, dist: nodes[i].hero.distanceTo(t.n.hero) }))
        .sort((x, y) => x.dist - y.dist);
      for (let k = 0; k < Math.min(perNode, sorted.length); k++) {
        tryAddEdge(i, sorted[k].j);
      }
    }
  };

  addBridges(0, 1, 2);
  addBridges(1, 2, 1);

  return { nodes, edges };
}

/**
 * Original 100% procedural "Living AI Neural Constellation 2.0" WebGL canvas.
 *
 * - 185 4-pointed star-neurons across 3 concentric shells with cursor awakening
 * - ~500 curved Bezier synaptic filaments with directional comet-tail thought impulses
 * - 2 delicate counter-tilted 3D astrolabe orbital rings with traveling champagne sparks
 * - 36 orbiting quantum photon sparks drifting organically between shells
 * - Perimeter-biased dissolve transition on inner tabs + elastic click/language pulse wave
 */
export const LITOrbCanvas: React.FC<LITOrbCanvasProps> = ({
  className = '',
  interactive = true,
  isHero = true,
  pulseTrigger = 0,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isHeroRef = useRef<boolean>(isHero);
  isHeroRef.current = isHero;
  const triggerPulseRef = useRef<boolean>(false);
  const prevPulseTriggerRef = useRef<number>(pulseTrigger);

  useEffect(() => {
    if (pulseTrigger > 0 && pulseTrigger !== prevPulseTriggerRef.current) {
      triggerPulseRef.current = true;
    }
    prevPulseTriggerRef.current = pulseTrigger;
  }, [pulseTrigger]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: false,
        antialias: true,
        powerPreference: 'low-power',
      });
    } catch {
      return;
    }

    const width = window.innerWidth;
    const height = window.innerHeight;
    const aspect = width / Math.max(height, 1);
    const getDpr = () => Math.min(window.devicePixelRatio || 1, 2);

    renderer.setPixelRatio(getDpr());
    renderer.setSize(width, height);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, aspect, 0.1, 100);
    const updateCameraFraming = (w: number, h: number) => {
      const asp = w / Math.max(h, 1);
      camera.aspect = asp;
      // Portrait camZ 7.10 fits the full neural sphere + astrolabe rings inside 390px width
      camera.position.z = asp < 0.82 ? 7.10 : 3.68;
      camera.updateProjectionMatrix();
    };
    updateCameraFraming(width, height);

    const sharedUniforms = {
      uTime: { value: 12.0 },
      uMorph: { value: isHero ? 1.0 : 0.0 },
      uClickWave: { value: 0.0 },
      uPixelRatio: { value: getDpr() },
      uResolution: { value: new THREE.Vector2(width * getDpr(), height * getDpr()) },
      uMouse: { value: new THREE.Vector2(0, 0) },
      uMouseNdc: { value: new THREE.Vector2(9.0, 9.0) },
      uAspect: { value: aspect },
    };

    // =========================================================================
    // LAYER 0: ULTRA-LIGHTWEIGHT VELVET OBSIDIAN BACKDROP & GRAVITATIONAL GLOW
    // =========================================================================
    const bgMat = new THREE.ShaderMaterial({
      uniforms: sharedUniforms,
      depthTest: false,
      depthWrite: false,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.999, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform float uMorph;
        uniform vec2 uResolution;
        uniform vec2 uMouse;

        void main() {
          float minDim = max(min(uResolution.x, uResolution.y), 1.0);
          vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution.xy) / minDim;
          vec2 mouseN = uMouse / max(uResolution.xy, vec2(1.0));
          vec2 bgUv = uv - mouseN * 0.06;
          float distC = length(bgUv);
          float mSmooth = smoothstep(0.0, 1.0, clamp(uMorph, 0.0, 1.0));

          float waveA = 0.5 + 0.5 * sin(bgUv.x * 2.2 + bgUv.y * 1.6 + uTime * 0.14);
          float waveB = 0.5 + 0.5 * cos(bgUv.x * 1.7 - bgUv.y * 2.3 - uTime * 0.11);
          float aurora = smoothstep(1.38, 0.10, distC) * (0.45 * waveA + 0.55 * waveB);

          vec3 obsidian = vec3(0.013, 0.009, 0.018);
          vec3 blushRose = vec3(0.085, 0.022, 0.052);
          vec3 warmGold = vec3(0.075, 0.042, 0.015);
          vec3 col = obsidian + mix(blushRose, warmGold, waveB) * aurora * mix(0.62, 0.72, mSmooth);

          float coreAura = exp(-distC * distC * 5.6) * 0.14 * mSmooth;
          float centerDim = mix(0.45, 1.0, smoothstep(0.05, 0.30, distC));
          col += mix(vec3(0.95, 0.44, 0.68), vec3(0.98, 0.76, 0.36), 0.52) * coreAura * centerDim;

          col *= 0.44 + 0.56 * smoothstep(1.52, 0.10, distC);

          float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          col = clamp(col + (ign - 0.5) / 255.0, 0.0, 1.0);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const bgQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMat);
    bgQuad.frustumCulled = false;
    bgQuad.renderOrder = -20;
    scene.add(bgQuad);

    // =========================================================================
    // LAYER 1: DETERMINISTIC 3-SHELL AI NEURAL TOPOLOGY
    // =========================================================================
    const { nodes, edges } = buildNeuralTopology();
    const organismGroup = new THREE.Group();
    scene.add(organismGroup);

    // Shared GLSL morph + spiral unwind + living breath + elastic click wave
    const morphChunk = `
      vec3 computeOrganismPos(vec3 heroPos, vec3 dissolvedPos, float morph, float t, float clickWave) {
        float m = smoothstep(0.0, 1.0, clamp(morph, 0.0, 1.0));
        vec3 p = mix(dissolvedPos, heroPos, m);
        float twist = (1.0 - m) * 1.15;
        float ct = cos(twist);
        float st = sin(twist);
        p.xz = mat2(ct, -st, st, ct) * p.xz;
        float rad = length(heroPos);
        float breath = sin(t * 0.90 + rad * 4.0) * 0.018 * m;
        float insight = clickWave > 0.001
          ? sin(clickWave * 3.14159265) * 0.038 * exp(-abs(rad - (1.0 - clickWave) * 1.15) * 4.5) * m
          : 0.0;
        p += normalize(heroPos + vec3(0.0001)) * (breath + insight);
        return p;
      }
    `;

    // =========================================================================
    // LAYER 2: CURVED BEZIER SYNAPTIC FILAMENTS (Directional Comet-Tail Pulses)
    // =========================================================================
    const SEGMENTS = 5;
    const vertsPerEdge = SEGMENTS * 2;
    const totalLineVerts = edges.length * vertsPerEdge;

    const lineHeroPos = new Float32Array(totalLineVerts * 3);
    const lineDissPos = new Float32Array(totalLineVerts * 3);
    const lineProgress = new Float32Array(totalLineVerts);
    const linePulsePhase = new Float32Array(totalLineVerts);
    const linePulseSpeed = new Float32Array(totalLineVerts);
    const lineColorMix = new Float32Array(totalLineVerts);
    const lineRadial = new Float32Array(totalLineVerts);

    const evalQuadBezier = (p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, t: number, out: THREE.Vector3) => {
      const inv = 1 - t;
      out.set(
        inv * inv * p0.x + 2 * inv * t * p1.x + t * t * p2.x,
        inv * inv * p0.y + 2 * inv * t * p1.y + t * t * p2.y,
        inv * inv * p0.z + 2 * inv * t * p1.z + t * t * p2.z
      );
    };

    const tmpH = new THREE.Vector3();
    const tmpD = new THREE.Vector3();
    let vIdx = 0;

    for (const edge of edges) {
      const nA = nodes[edge.a];
      const nB = nodes[edge.b];
      for (let s = 0; s < SEGMENTS; s++) {
        const t0 = s / SEGMENTS;
        const t1 = (s + 1) / SEGMENTS;
        for (const tVal of [t0, t1]) {
          evalQuadBezier(nA.hero, edge.bowHero, nB.hero, tVal, tmpH);
          evalQuadBezier(nA.dissolved, edge.bowDissolved, nB.dissolved, tVal, tmpD);

          lineHeroPos[vIdx * 3] = tmpH.x;
          lineHeroPos[vIdx * 3 + 1] = tmpH.y;
          lineHeroPos[vIdx * 3 + 2] = tmpH.z;

          lineDissPos[vIdx * 3] = tmpD.x;
          lineDissPos[vIdx * 3 + 1] = tmpD.y;
          lineDissPos[vIdx * 3 + 2] = tmpD.z;

          lineProgress[vIdx] = tVal;
          linePulsePhase[vIdx] = edge.phase;
          linePulseSpeed[vIdx] = edge.speed;
          lineColorMix[vIdx] = THREE.MathUtils.lerp(nA.colorMix, nB.colorMix, tVal);
          lineRadial[vIdx] = tmpH.length();
          vIdx++;
        }
      }
    }

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(lineHeroPos, 3));
    lineGeo.setAttribute('aDissolvedPos', new THREE.BufferAttribute(lineDissPos, 3));
    lineGeo.setAttribute('aProgress', new THREE.BufferAttribute(lineProgress, 1));
    lineGeo.setAttribute('aPulsePhase', new THREE.BufferAttribute(linePulsePhase, 1));
    lineGeo.setAttribute('aPulseSpeed', new THREE.BufferAttribute(linePulseSpeed, 1));
    lineGeo.setAttribute('aColorMix', new THREE.BufferAttribute(lineColorMix, 1));
    lineGeo.setAttribute('aRadial', new THREE.BufferAttribute(lineRadial, 1));

    const lineMat = new THREE.ShaderMaterial({
      uniforms: sharedUniforms,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      vertexShader: `
        attribute vec3 aDissolvedPos;
        attribute float aProgress;
        attribute float aPulsePhase;
        attribute float aPulseSpeed;
        attribute float aColorMix;
        attribute float aRadial;

        uniform float uTime;
        uniform float uMorph;
        uniform float uClickWave;
        uniform vec2 uMouseNdc;
        uniform float uAspect;

        varying float vProgress;
        varying float vPulsePhase;
        varying float vPulseSpeed;
        varying float vColorMix;
        varying float vViewZ;
        varying float vRadial;
        varying float vCursorAwake;

        ${morphChunk}

        void main() {
          float m = smoothstep(0.0, 1.0, clamp(uMorph, 0.0, 1.0));
          vec3 pos = computeOrganismPos(position, aDissolvedPos, uMorph, uTime, uClickWave);
          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          gl_Position = projectionMatrix * mvPos;

          vec2 ndc = gl_Position.xy / max(gl_Position.w, 0.001);
          float dMouse = length((ndc - uMouseNdc) * vec2(uAspect, 1.0));
          vCursorAwake = exp(-dMouse * dMouse * 14.0) * m;

          vViewZ = mvPos.z;
          vProgress = aProgress;
          vPulsePhase = aPulsePhase;
          vPulseSpeed = aPulseSpeed;
          vColorMix = aColorMix;
          vRadial = aRadial;
        }
      `,
      fragmentShader: `
        precision highp float;

        uniform float uTime;
        uniform float uMorph;
        uniform float uClickWave;

        varying float vProgress;
        varying float vPulsePhase;
        varying float vPulseSpeed;
        varying float vColorMix;
        varying float vViewZ;
        varying float vRadial;
        varying float vCursorAwake;

        void main() {
          float m = smoothstep(0.0, 1.0, clamp(uMorph, 0.0, 1.0));
          float depthFade = mix(0.28, 1.0, smoothstep(-4.8, -2.5, vViewZ));
          float endTaper = 0.45 + 0.55 * sin(vProgress * 3.14159265);

          vec3 rose = vec3(0.95, 0.48, 0.72);
          vec3 gold = vec3(0.99, 0.78, 0.38);
          vec3 pearl = vec3(1.00, 0.94, 0.80);

          vec3 baseCol = mix(rose, gold, vColorMix);

          // Directional comet-tail thought impulse along each curved Bezier axon
          float p = fract(uTime * vPulseSpeed + vPulsePhase);
          float delta = fract(p - vProgress);
          float head = exp(-delta * delta * 260.0);
          float tail = exp(-delta * 9.5) * smoothstep(0.42, 0.0, delta) * 0.65;
          float impulse = head + tail;

          float waveFront = (1.0 - uClickWave) * 1.15;
          float shock = uClickWave > 0.001 ? exp(-abs(vRadial - waveFront) * 12.0) * uClickWave : 0.0;

          vec3 col = baseCol * (0.55 + 0.45 * endTaper + 0.45 * vCursorAwake)
                   + pearl * impulse * 1.38
                   + gold * (shock * 1.25 + vCursorAwake * 0.30);

          float alphaBase = mix(0.10, 0.42, m);
          float alpha = (alphaBase * endTaper + impulse * mix(0.16, 0.64, m) + shock * 0.55 + vCursorAwake * 0.24) * depthFade;

          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
        }
      `,
    });

    const filamentsMesh = new THREE.LineSegments(lineGeo, lineMat);
    filamentsMesh.frustumCulled = false;
    organismGroup.add(filamentsMesh);

    // =========================================================================
    // LAYER 2.5: TWO DELICATE 3D ASTROLABE ORBITAL RINGS
    // =========================================================================
    const buildAstrolabeRing = (radius: number, rotX: number, rotZ: number, speed: number, offset: number, tintGold: number) => {
      const segs = 96;
      const pts = new Float32Array(segs * 3);
      const angles = new Float32Array(segs);
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        pts[i * 3] = Math.cos(a) * radius;
        pts[i * 3 + 1] = 0;
        pts[i * 3 + 2] = Math.sin(a) * radius;
        angles[i] = i / segs;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
      geo.setAttribute('aAngle', new THREE.BufferAttribute(angles, 1));

      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: sharedUniforms.uTime,
          uMorph: sharedUniforms.uMorph,
          uClickWave: sharedUniforms.uClickWave,
          uSpeed: { value: speed },
          uOffset: { value: offset },
          uTintGold: { value: tintGold },
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
        vertexShader: `
          attribute float aAngle;
          uniform float uMorph;
          varying float vAngle;
          void main() {
            vAngle = aAngle;
            float m = smoothstep(0.0, 1.0, clamp(uMorph, 0.0, 1.0));
            vec3 pos = position * mix(1.65, 1.0, m);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
          }
        `,
        fragmentShader: `
          precision highp float;
          uniform float uTime;
          uniform float uMorph;
          uniform float uClickWave;
          uniform float uSpeed;
          uniform float uOffset;
          uniform float uTintGold;
          varying float vAngle;

          void main() {
            float m = smoothstep(0.15, 0.95, clamp(uMorph, 0.0, 1.0));
            if (m < 0.005) discard;

            float headA = fract(uTime * uSpeed + uOffset);
            float headB = fract(headA + 0.5);
            float dA = min(abs(vAngle - headA), 1.0 - abs(vAngle - headA));
            float dB = min(abs(vAngle - headB), 1.0 - abs(vAngle - headB));
            float spark = exp(-dA * dA * 90.0) + exp(-dB * dB * 90.0);

            vec3 base = mix(vec3(0.95, 0.52, 0.74), vec3(0.99, 0.80, 0.42), uTintGold);
            vec3 col = mix(base, vec3(1.0, 0.95, 0.84), clamp(spark * 0.85, 0.0, 1.0));
            float flash = uClickWave * 0.25;
            float alpha = (0.09 + spark * 0.42 + flash) * m;
            gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.85));
          }
        `,
      });

      const ring = new THREE.LineLoop(geo, mat);
      ring.frustumCulled = false;
      // Armillary-style rings tilted vertically enough so 3D sphere never pokes past them
      ring.rotation.set(rotX, 0, rotZ);
      organismGroup.add(ring);
      return { ring, geo, mat };
    };

    const ring1 = buildAstrolabeRing(1.06, 0.95, 0.55, 0.085, 0.0, 0.25);
    const ring2 = buildAstrolabeRing(1.13, -0.95, -0.55, -0.062, 0.35, 0.78);

    // =========================================================================
    // LAYER 3: 185 LIVING 4-POINTED STAR-NEURONS (with Cursor Awakening)
    // =========================================================================
    const nodeHeroPos = new Float32Array(nodes.length * 3);
    const nodeDissPos = new Float32Array(nodes.length * 3);
    const nodePhase = new Float32Array(nodes.length);
    const nodeSize = new Float32Array(nodes.length);
    const nodeColorMix = new Float32Array(nodes.length);
    const nodeRadial = new Float32Array(nodes.length);

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      nodeHeroPos[i * 3] = n.hero.x;
      nodeHeroPos[i * 3 + 1] = n.hero.y;
      nodeHeroPos[i * 3 + 2] = n.hero.z;

      nodeDissPos[i * 3] = n.dissolved.x;
      nodeDissPos[i * 3 + 1] = n.dissolved.y;
      nodeDissPos[i * 3 + 2] = n.dissolved.z;

      nodePhase[i] = n.phase;
      nodeSize[i] = n.size;
      nodeColorMix[i] = n.colorMix;
      nodeRadial[i] = n.hero.length();
    }

    const nodeGeo = new THREE.BufferGeometry();
    nodeGeo.setAttribute('position', new THREE.BufferAttribute(nodeHeroPos, 3));
    nodeGeo.setAttribute('aDissolvedPos', new THREE.BufferAttribute(nodeDissPos, 3));
    nodeGeo.setAttribute('aPhase', new THREE.BufferAttribute(nodePhase, 1));
    nodeGeo.setAttribute('aSize', new THREE.BufferAttribute(nodeSize, 1));
    nodeGeo.setAttribute('aColorMix', new THREE.BufferAttribute(nodeColorMix, 1));
    nodeGeo.setAttribute('aRadial', new THREE.BufferAttribute(nodeRadial, 1));

    const nodeMat = new THREE.ShaderMaterial({
      uniforms: sharedUniforms,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      vertexShader: `
        attribute vec3 aDissolvedPos;
        attribute float aPhase;
        attribute float aSize;
        attribute float aColorMix;
        attribute float aRadial;

        uniform float uTime;
        uniform float uMorph;
        uniform float uClickWave;
        uniform float uPixelRatio;
        uniform vec2 uMouseNdc;
        uniform float uAspect;

        varying float vColorMix;
        varying float vDepthFade;
        varying float vFire;
        varying float vMorph;
        varying float vCursorAwake;

        ${morphChunk}

        void main() {
          vec3 pos = computeOrganismPos(position, aDissolvedPos, uMorph, uTime, uClickWave);
          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          gl_Position = projectionMatrix * mvPos;
          float m = smoothstep(0.0, 1.0, clamp(uMorph, 0.0, 1.0));

          vec2 ndc = gl_Position.xy / max(gl_Position.w, 0.001);
          float dMouse = length((ndc - uMouseNdc) * vec2(uAspect, 1.0));
          float cursorAwake = exp(-dMouse * dMouse * 14.0) * m;

          float twinkle = 0.78 + 0.22 * sin(uTime * 1.4 + aPhase * 2.3);
          float fire = pow(0.5 + 0.5 * sin(uTime * 1.8 + aPhase * 3.0), 6.0);
          float waveFront = (1.0 - uClickWave) * 1.15;
          float shock = uClickWave > 0.001 ? exp(-abs(aRadial - waveFront) * 12.0) * uClickWave : 0.0;

          float dist = max(-mvPos.z, 1.0);
          float basePt = aSize * (62.0 / dist) * (0.92 + 0.35 * fire + 0.55 * shock + 0.26 * cursorAwake) * mix(0.75, 1.0, m);
          gl_PointSize = clamp(basePt * uPixelRatio, 4.0, 76.0);

          vColorMix = aColorMix;
          vDepthFade = mix(0.32, 1.0, smoothstep(-5.0, -2.5, mvPos.z));
          vFire = (0.65 * twinkle + 0.75 * fire + 0.90 * shock + 0.55 * cursorAwake);
          vMorph = m;
          vCursorAwake = cursorAwake;
        }
      `,
      fragmentShader: `
        precision highp float;

        varying float vColorMix;
        varying float vDepthFade;
        varying float vFire;
        varying float vMorph;
        varying float vCursorAwake;

        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float r = length(p);
          if (r > 0.5) discard;

          float core = exp(-r * r * 52.0);
          float halo = exp(-r * r * 11.0) * 0.52;
          float rayH = exp(-abs(p.y) * 34.0) * exp(-abs(p.x) * 7.5);
          float rayV = exp(-abs(p.x) * 34.0) * exp(-abs(p.y) * 7.5);
          float diag1 = exp(-abs(p.x + p.y) * 30.0) * exp(-abs(p.x - p.y) * 12.0) * 0.35;
          float diag2 = exp(-abs(p.x - p.y) * 30.0) * exp(-abs(p.x + p.y) * 12.0) * 0.35;

          float starShape = core * 1.25 + halo + (rayH + rayV) * 0.42 + (diag1 + diag2) * 0.25;

          vec3 rose = vec3(0.98, 0.54, 0.76);
          vec3 gold = vec3(1.00, 0.82, 0.42);
          vec3 pearl = vec3(1.00, 0.97, 0.92);

          vec3 col = mix(rose, gold, vColorMix);
          col = mix(col, pearl, clamp(core * 1.15 + (rayH + rayV) * 0.35 + vCursorAwake * 0.35, 0.0, 1.0));

          float alpha = starShape * vDepthFade * (0.72 + 0.35 * vFire) * mix(0.32, 1.0, vMorph);
          gl_FragColor = vec4(col * alpha, clamp(alpha, 0.0, 1.0));
        }
      `,
    });

    const neuronsMesh = new THREE.Points(nodeGeo, nodeMat);
    neuronsMesh.frustumCulled = false;
    organismGroup.add(neuronsMesh);

    // =========================================================================
    // LAYER 3.5: 36 ORBITING QUANTUM PHOTON SPARKS (Spherical Harmonic Orbits)
    // =========================================================================
    const photonRand = mulberry32(42917);
    const photonCount = 36;
    const photonParams = new Float32Array(photonCount * 4); // radius, speed, phase, incl
    const photonColorMix = new Float32Array(photonCount);
    const photonDummyPos = new Float32Array(photonCount * 3);

    for (let i = 0; i < photonCount; i++) {
      photonParams[i * 4] = 0.22 + photonRand() * 0.54;
      photonParams[i * 4 + 1] = (0.18 + photonRand() * 0.28) * (photonRand() > 0.5 ? 1 : -1);
      photonParams[i * 4 + 2] = photonRand() * Math.PI * 2;
      photonParams[i * 4 + 3] = (photonRand() - 0.5) * Math.PI;
      photonColorMix[i] = photonRand();
    }

    const photonGeo = new THREE.BufferGeometry();
    photonGeo.setAttribute('position', new THREE.BufferAttribute(photonDummyPos, 3));
    photonGeo.setAttribute('aOrbit', new THREE.BufferAttribute(photonParams, 4));
    photonGeo.setAttribute('aColorMix', new THREE.BufferAttribute(photonColorMix, 1));

    const photonMat = new THREE.ShaderMaterial({
      uniforms: sharedUniforms,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      vertexShader: `
        attribute vec4 aOrbit;
        attribute float aColorMix;
        uniform float uTime;
        uniform float uMorph;
        uniform float uClickWave;
        uniform float uPixelRatio;
        varying float vColorMix;
        varying float vAlpha;

        void main() {
          float m = smoothstep(0.0, 1.0, clamp(uMorph, 0.0, 1.0));
          float r = aOrbit.x * mix(2.25, 1.0, m);
          float a = uTime * aOrbit.y + aOrbit.z;
          float inc = aOrbit.w;

          vec3 pos = vec3(
            cos(a) * r,
            sin(a * 0.9 + inc) * r * 0.72,
            sin(a) * cos(inc) * r
          );

          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          float dist = max(-mvPos.z, 1.0);
          float pulse = 0.7 + 0.3 * sin(uTime * 2.2 + aOrbit.z * 3.0);
          gl_PointSize = clamp((24.0 / dist) * (0.9 + 0.45 * uClickWave) * pulse * uPixelRatio, 3.0, 26.0);

          vColorMix = aColorMix;
          vAlpha = (0.48 + 0.42 * uClickWave) * pulse * mix(0.28, 0.92, m);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        precision highp float;
        varying float vColorMix;
        varying float vAlpha;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float r = length(p);
          if (r > 0.5) discard;
          float glow = exp(-r * r * 18.0);
          vec3 col = mix(vec3(0.98, 0.56, 0.78), vec3(1.00, 0.86, 0.48), vColorMix);
          gl_FragColor = vec4(col * glow, glow * vAlpha);
        }
      `,
    });

    const photonsMesh = new THREE.Points(photonGeo, photonMat);
    photonsMesh.frustumCulled = false;
    organismGroup.add(photonsMesh);

    // =========================================================================
    // LAYER 4: AMBIENT DEEP-SPACE STARDUST (110 distant micro-stars)
    // =========================================================================
    const dustRand = mulberry32(88421);
    const dustCount = 110;
    const dustPositions = new Float32Array(dustCount * 3);
    const dustColors = new Float32Array(dustCount * 3);
    const cRose = new THREE.Color(0xf9a8d4);
    const cGold = new THREE.Color(0xfcd34d);
    const cPearl = new THREE.Color(0xfff5eb);

    for (let i = 0; i < dustCount; i++) {
      dustPositions[i * 3] = (dustRand() - 0.5) * 14.0;
      dustPositions[i * 3 + 1] = (dustRand() - 0.5) * 9.0;
      dustPositions[i * 3 + 2] = -2.0 - dustRand() * 9.0;
      const pick = dustRand();
      const c = pick < 0.45 ? cRose : pick < 0.82 ? cGold : cPearl;
      dustColors[i * 3] = c.r;
      dustColors[i * 3 + 1] = c.g;
      dustColors[i * 3 + 2] = c.b;
    }

    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
    dustGeo.setAttribute('color', new THREE.BufferAttribute(dustColors, 3));

    const dustTex = createMicroStarTexture();
    const dustMat = new THREE.PointsMaterial({
      size: 0.095,
      map: dustTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.42,
      sizeAttenuation: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });
    const dust = new THREE.Points(dustGeo, dustMat);
    scene.add(dust);

    // =========================================================================
    // INTERACTION, RESIZE, VSYNC-ALIGNED FRAME PACING & GPU SLEEP
    // =========================================================================
    const mouseTarget = { x: 0, y: 0 };
    const mouseNdcTarget = { x: 9.0, y: 9.0 };

    const handleMouseMove = (e: MouseEvent) => {
      if (!interactive) return;
      mouseTarget.x = e.clientX - window.innerWidth / 2;
      mouseTarget.y = e.clientY - window.innerHeight / 2;
      mouseNdcTarget.x = (e.clientX / Math.max(window.innerWidth, 1)) * 2 - 1;
      mouseNdcTarget.y = -(e.clientY / Math.max(window.innerHeight, 1)) * 2 + 1;
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!interactive || !e.touches[0]) return;
      const tx = e.touches[0].clientX;
      const ty = e.touches[0].clientY;
      mouseTarget.x = tx - window.innerWidth / 2;
      mouseTarget.y = ty - window.innerHeight / 2;
      mouseNdcTarget.x = (tx / Math.max(window.innerWidth, 1)) * 2 - 1;
      mouseNdcTarget.y = -(ty / Math.max(window.innerHeight, 1)) * 2 + 1;
    };

    const handleMouseLeave = () => {
      mouseNdcTarget.x = 9.0;
      mouseNdcTarget.y = 9.0;
    };

    const handlePointerDown = () => {
      if (!interactive || !isHeroRef.current) return;
      sharedUniforms.uClickWave.value = 1.0;
    };

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const dpr = getDpr();
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h);
      updateCameraFraming(w, h);
      sharedUniforms.uPixelRatio.value = dpr;
      sharedUniforms.uAspect.value = w / Math.max(h, 1);
      sharedUniforms.uResolution.value.set(w * dpr, h * dpr);
    };

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    document.addEventListener('mouseleave', handleMouseLeave);
    window.addEventListener('resize', handleResize);

    const clock = new THREE.Clock();
    let animationFrameId = 0;
    let isHidden = document.hidden;
    let lastRenderMs = 0;
    let spinY = 0.0;
    const HERO_FRAME_MS = 1000 / 60;

    const handleVisibilityChange = () => {
      isHidden = document.hidden;
      if (!isHidden) {
        clock.getDelta();
        lastRenderMs = 0;
        cancelAnimationFrame(animationFrameId);
        animationFrameId = requestAnimationFrame(animate);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const animate = (nowMs = 0) => {
      if (isHidden) return;
      animationFrameId = requestAnimationFrame(animate);

      const isSettledInner = !isHeroRef.current && sharedUniforms.uMorph.value < 0.015;
      if (isSettledInner) {
        if (lastRenderMs > 0 && nowMs - lastRenderMs < 31.0) return;
        lastRenderMs = nowMs;
      } else if (lastRenderMs > 0) {
        const deltaMs = nowMs - lastRenderMs;
        if (deltaMs < HERO_FRAME_MS - 2.0) return;
        lastRenderMs = nowMs - (deltaMs % HERO_FRAME_MS);
      } else {
        lastRenderMs = nowMs;
      }

      const d = Math.min(clock.getDelta(), 0.1);
      sharedUniforms.uTime.value += d;
      const t = sharedUniforms.uTime.value;

      if (triggerPulseRef.current) {
        sharedUniforms.uClickWave.value = 1.0;
        triggerPulseRef.current = false;
      }

      if (sharedUniforms.uClickWave.value > 0.001) {
        sharedUniforms.uClickWave.value = Math.max(0.0, sharedUniforms.uClickWave.value - d * 0.98);
      }

      sharedUniforms.uMouse.value.x += (mouseTarget.x - sharedUniforms.uMouse.value.x) * 0.055;
      sharedUniforms.uMouse.value.y += (mouseTarget.y - sharedUniforms.uMouse.value.y) * 0.055;
      sharedUniforms.uMouseNdc.value.x += (mouseNdcTarget.x - sharedUniforms.uMouseNdc.value.x) * 0.08;
      sharedUniforms.uMouseNdc.value.y += (mouseNdcTarget.y - sharedUniforms.uMouseNdc.value.y) * 0.08;

      const targetMorph = isHeroRef.current ? 1.0 : 0.0;
      sharedUniforms.uMorph.value += (targetMorph - sharedUniforms.uMorph.value) * 0.052;
      const m = sharedUniforms.uMorph.value;

      spinY += d * (0.04 + 0.10 * m);
      const mouseNormX = sharedUniforms.uMouse.value.x / Math.max(window.innerWidth * 0.5, 1);
      const mouseNormY = sharedUniforms.uMouse.value.y / Math.max(window.innerHeight * 0.5, 1);

      organismGroup.rotation.y = spinY + mouseNormX * 0.48 * m;
      organismGroup.rotation.x = Math.sin(t * 0.22) * 0.18 * m + mouseNormY * 0.28 * m;
      organismGroup.position.y = (window.innerWidth / Math.max(window.innerHeight, 1) < 0.82 ? 0.06 : 0.0) * m;

      dust.rotation.z = -0.012 * t;
      dust.rotation.y = 0.008 * t;

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(animationFrameId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('mouseleave', handleMouseLeave);
      window.removeEventListener('resize', handleResize);

      bgQuad.geometry.dispose();
      bgMat.dispose();
      lineGeo.dispose();
      lineMat.dispose();
      ring1.geo.dispose();
      ring1.mat.dispose();
      ring2.geo.dispose();
      ring2.mat.dispose();
      nodeGeo.dispose();
      nodeMat.dispose();
      photonGeo.dispose();
      photonMat.dispose();
      dustGeo.dispose();
      dustMat.dispose();
      dustTex.dispose();
      renderer.dispose();
    };
  }, [interactive]);

  return (
    <div
      ref={containerRef}
      className={`fixed inset-0 w-screen h-screen pointer-events-none z-0 overflow-hidden ${className}`}
      style={{ background: '#050408' }}
    >
      <canvas ref={canvasRef} className="w-full h-full block" />
      <div
        className={`absolute inset-0 pointer-events-none transition-opacity duration-700 ease-out ${
          isHero ? 'opacity-0 bg-transparent' : 'opacity-100 bg-[#050408]/72'
        }`}
      />
    </div>
  );
};

export default LITOrbCanvas;
