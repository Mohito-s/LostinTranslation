import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';

interface LITOrbCanvasProps {
  className?: string;
  interactive?: boolean;
  isHero?: boolean;
}

/**
 * Generates a crisp radial glow sprite procedurally on an offscreen 2D canvas.
 * Zero external image assets.
 */
function createProceduralSparkTexture(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0.0, 'rgba(255, 250, 244, 1.0)');
    grad.addColorStop(0.24, 'rgba(255, 198, 220, 0.80)');
    grad.addColorStop(0.56, 'rgba(247, 196, 110, 0.25)');
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

const MAX_PHYSICAL_PIXELS = 4_500_000;

function calcDpr(w: number, h: number): number {
  const raw = window.devicePixelRatio || 1;
  const capped = Math.min(raw, 2.0);
  const budget = Math.sqrt(MAX_PHYSICAL_PIXELS / Math.max(w * h, 1));
  return Math.min(capped, budget);
}

/**
 * Original 100% procedural "Obsidian Semantic Lens" WebGL canvas for LostInTranslation.
 *
 * - Hero (`isHero = true`): intact smoked-obsidian optical crystal sphere (IOR 1.465) with
 *   analytical sub-pixel edge anti-aliasing, studio softbox reflection, dual blush-rose &
 *   champagne-gold Fresnel rims, and two living self-shadowing 3D silk caustic streams
 *   weaving inside the glass mantle around a calm dark center pocket for Hero typography.
 * - Inner tabs (`isHero = false`): the crystal shell melts & expands smoothly while the
 *   inner rose-gold silk aurora unwraps across the velvet obsidian backdrop with zero
 *   raymarch loop overhead once settled.
 */
export const LITOrbCanvas: React.FC<LITOrbCanvasProps> = ({
  className = '',
  interactive = true,
  isHero = true,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isHeroRef = useRef<boolean>(isHero);
  isHeroRef.current = isHero;

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: false,
        antialias: false,
        powerPreference: 'low-power',
      });
    } catch {
      return;
    }

    const width = window.innerWidth;
    const height = window.innerHeight;
    const aspect = width / Math.max(height, 1);

    renderer.setPixelRatio(calcDpr(width, height));
    renderer.setSize(width, height);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(65, aspect, 0.5, 400);
    camera.position.set(0, 0, 50);

    // =========================================================================
    // OBSIDIAN SEMANTIC LENS — REFRACTIVE CRYSTAL & LIVING 3D SILK CAUSTICS
    // =========================================================================
    const vertexShader = `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.999, 1.0);
      }
    `;

    const fragmentShader = `
      precision highp float;

      varying vec2 vUv;
      uniform float uTime;
      uniform vec2 uResolution;
      uniform vec2 uMouse;
      uniform float uMorph;     // 1.0 = Hero Crystal Lens, 0.0 = Unwrapped Inner-Tab Silk
      uniform float uClickWave; // Decaying resonance impulse on pointer click/tap

      mat2 rot2(float a) {
        float c = cos(a);
        float s = sin(a);
        return mat2(c, -s, s, c);
      }

      void main() {
        float minDim = max(min(uResolution.x, uResolution.y), 1.0);
        float aspect = uResolution.x / max(uResolution.y, 1.0);
        bool isPortrait = aspect < 0.82;

        float m = clamp(uMorph, 0.0, 1.0);
        float mSmooth = smoothstep(0.0, 1.0, m);
        float shellStrength = smoothstep(0.10, 0.95, m);

        // Aspect-normalized coordinates with balanced vertical framing
        vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution.xy) / minDim;
        if (isPortrait) {
          uv.y += 0.02 * mSmooth;
        } else {
          uv.y += 0.025 * mSmooth;
        }

        vec2 mouseN = uMouse / max(uResolution.xy, vec2(1.0));

        // Interleaved Gradient Noise (IGN): kills volumetric slicing & 8-bit dark banding
        float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

        // 1. Fast Analytical Velvet Obsidian Backdrop (zero noise loops on empty sky)
        vec2 bgUv = uv - mouseN * 0.08;
        float distC = length(bgUv);
        float auroraWaveA = 0.5 + 0.5 * sin(bgUv.x * 2.4 + bgUv.y * 1.7 + uTime * 0.14);
        float auroraWaveB = 0.5 + 0.5 * cos(bgUv.x * 1.8 - bgUv.y * 2.3 - uTime * 0.11);
        float auroraMask = smoothstep(1.35, 0.12, distC) * (0.45 * auroraWaveA + 0.55 * auroraWaveB);

        vec3 obsidianBase = vec3(0.014, 0.010, 0.019);
        vec3 velvetRose   = vec3(0.09, 0.026, 0.056);
        vec3 velvetGold   = vec3(0.08, 0.046, 0.016);
        vec3 bgCol = obsidianBase + mix(velvetRose, velvetGold, auroraWaveB) * auroraMask * mix(0.65, 0.55, mSmooth);
        bgCol *= 0.42 + 0.58 * smoothstep(1.50, 0.10, distC);

        // Lightweight analytical 2D silk shimmer when settled on inner tabs (0 ray steps!)
        if (m < 0.012) {
          float w1 = sin(bgUv.x * 2.9 + uTime * 0.16 + 0.7 * cos(bgUv.y * 2.1 - uTime * 0.12));
          float w2 = cos(bgUv.y * 2.6 - uTime * 0.14 + 0.7 * sin(bgUv.x * 2.2 + uTime * 0.10));
          float ribbonA = exp(-abs(w1 + 0.35 * w2) * 3.2);
          float ribbonB = exp(-abs(w2 - 0.35 * w1) * 3.6);
          bgCol += vec3(0.11, 0.032, 0.068) * ribbonA + vec3(0.10, 0.062, 0.022) * ribbonB;
        }

        // 2. Analytical Ray-Sphere Setup (Studio-Anchored Camera Space)
        float fovScale = isPortrait ? 1.18 : 1.0;
        float focal = 1.38;
        vec3 rd = normalize(vec3(uv * fovScale, -focal));

        float heroCamDist = isPortrait ? 3.12 : 3.92;
        float camDist = mix(3.68, heroCamDist, mSmooth) + sin(uTime * 0.32) * 0.03 * m;
        vec3 ro = vec3(-mouseN.x * 0.22, mouseN.y * 0.16, 0.0) * mix(0.35, 1.0, mSmooth);
        ro.z = camDist;

        // Expanding radius: intact ~64% height sphere on Hero -> full-screen veil on inner tabs
        float R = mix(2.94, 1.00 + 0.008 * sin(uTime * 0.65), pow(mSmooth, 0.75));

        // Exact impact parameter & world-space 1-pixel footprint (unconditional, NO fwidth in branches!)
        float tca = -dot(ro, rd);
        vec3 qc = ro + rd * tca;
        float imp = length(qc);
        float pxWorld = (fovScale * max(tca, 0.5)) / (focal * minDim);

        // Razor-smooth 1.5-pixel analytical anti-aliasing ramp
        float edgeAA = 1.0 - smoothstep(R - 0.75 * pxWorld, R + 0.75 * pxWorld, imp);

        vec3 finalCol = bgCol;

        // 3. 0-Step Empty Space Skip: only evaluate crystal & silk inside the sphere silhouette
        if (edgeAA > 0.001 && m >= 0.012) {
          float impClamped = min(imp, R * 0.9998);
          float h = sqrt(max(R * R - impClamped * impClamped, 0.0));
          vec3 N = normalize(ro + rd * (tca - h));
          vec3 pEntry = N * R;

          // Snell refraction & single-pass chromatic dispersion
          float eta = mix(1.0, 1.0 / 1.465, shellStrength);
          vec3 rd_in = normalize(refract(rd, N, eta));
          vec3 dispVec = refract(rd, N, mix(1.0, 1.0 / 1.435, shellStrength))
                       - refract(rd, N, mix(1.0, 1.0 / 1.500, shellStrength));
          float chordIn = max(-2.0 * R * dot(N, rd_in), 0.001);

          // Studio-anchored smoked crystal glass shading (never rotates with interior!)
          vec3 V = -rd;
          float NdotV = clamp(dot(N, V), 0.0, 1.0);
          float F = 0.038 + 0.962 * pow(1.0 - NdotV, 4.2);

          float glassPath = 2.0 * h;
          vec3 glassTrans = exp(-vec3(3.15, 3.65, 3.25) * glassPath * shellStrength);

          vec3 keyDir = normalize(vec3(0.55, 0.68, 0.48));
          float bodyShade = 0.22 + 0.78 * smoothstep(-0.65, 0.85, dot(N, keyDir));
          vec3 crystalBody = vec3(0.011, 0.006, 0.015) * bodyShade;

          vec3 R_refl = reflect(rd, N);
          // Crisp curved studio softbox highlight (sharp optical glass gleam, not milky fog)
          vec3 softboxDir = normalize(vec3(0.56, 0.70, 0.44));
          float sbDot = max(dot(R_refl, softboxDir), 0.0);
          float softboxWindow = smoothstep(0.952, 0.992, sbDot) * (0.28 + 0.72 * F);
          float softboxBloom  = pow(sbDot, 28.0) * 0.14;

          // Upper-left jewel pinpoint catchlight
          float pinLight = smoothstep(0.986, 0.998, max(dot(R_refl, normalize(vec3(-0.46, 0.78, 0.42))), 0.0)) * 0.34;

          // Anisotropic dual-pole Fresnel rim: Blush Rose-Quartz (BL) + Champagne-Gold (TR) + Razor Pearl Edge
          float rimWide  = pow(1.0 - NdotV, 4.2);
          float rimRazor = pow(1.0 - NdotV, 10.5);
          float blMask   = clamp(dot(N, normalize(vec3(-0.74, -0.56, 0.37))) * 0.5 + 0.5, 0.0, 1.0);
          float trMask   = clamp(dot(N, normalize(vec3( 0.64,  0.62, 0.45))) * 0.5 + 0.5, 0.0, 1.0);

          vec3 surfaceReflections =
            vec3(1.00, 0.96, 0.92) * (softboxWindow * 0.62 + softboxBloom + pinLight) +
            vec3(0.96, 0.38, 0.66) * (rimWide * blMask * 0.62) +
            vec3(1.00, 0.78, 0.36) * (rimWide * trMask * 0.48) +
            vec3(1.00, 0.88, 0.80) * (rimRazor * 0.52);

          // Internal concave back-wall crescent reflection
          vec3 pExit = pEntry + rd_in * chordIn;
          vec3 N_back = pExit / R;
          vec3 R_back = reflect(rd_in, -N_back);
          float backCrescent = pow(max(dot(R_back, normalize(vec3(-0.48, -0.52, 0.70))), 0.0), 9.0);

          // Subtle astrolabe meridian interference whisper on inner lens mantle
          vec3 mPos = pEntry / R;
          mPos.xz *= rot2(uTime * 0.08 + mouseN.x * 0.35);
          mPos.yz *= rot2(0.35 - mouseN.y * 0.25);
          float meridian1 = exp(-abs(mPos.y - 0.14 * sin(mPos.x * 2.0)) * 75.0);
          float meridian2 = exp(-abs(mPos.x * 0.86 + mPos.z * 0.51) * 80.0);
          float astrolabe = (meridian1 * 0.55 + meridian2 * 0.45) * smoothstep(0.28, 0.92, 1.0 - NdotV) * 0.18 * shellStrength;
          surfaceReflections += mix(vec3(0.98, 0.68, 0.82), vec3(1.0, 0.84, 0.52), 0.5) * astrolabe;

          // 4. Living 3D Silk Caustics Interior (24 silky smooth steps Hero, 10 steps dissolving)
          const int STEPS = 24;
          float dt = chordIn / float(STEPS);
          vec3 interiorCol = vec3(0.0);
          float transmittance = 1.0;

          float rotY = uTime * 0.16 + mouseN.x * 0.68;
          float rotX = uTime * 0.09 - mouseN.y * 0.44;
          mat2 mRotY = rot2(rotY);
          mat2 mRotX = rot2(rotX);

          float t1 = uTime * 0.28;
          float t2 = uTime * 0.19;
          float spaceFreq = mix(0.62, 1.05, mSmooth);

          for (int i = 0; i < STEPS; i++) {
            if (m < 0.12 && i >= 10) break;

            // Uniform midpoint sampling removes IGN stipple/mesh grain while 24 steps stay silky smooth
            float s = (float(i) + 0.5) * dt;
            vec3 pWorld = pEntry + rd_in * s;
            float rNorm = length(pWorld) / R;

            // Thick clear optical glass mantle on Hero; opens up when dissolving
            float heroMantle = smoothstep(0.96, 0.66, rNorm);
            float tabEnvelope = smoothstep(1.05, 0.25, rNorm);
            float radialEnv = mix(tabEnvelope, heroMantle, shellStrength);

            // Living 3D silk flow space (continuous unbroken sheets, ZERO holes)
            vec3 q = (pWorld / max(R, 1.0)) * mix(2.1, 1.0, mSmooth) * spaceFreq;
            q.xz *= mRotY;
            q.yz *= mRotX;

            vec3 w = q;
            w.xz *= rot2(q.y * 1.35 + 0.42 * sin(t2 + length(q.xz) * 1.8));
            w += 0.34 * vec3(
              sin(w.y * 2.1 + t1) * cos(w.z * 1.7 - t2),
              sin(w.z * 2.0 - t1 * 0.8) * cos(w.x * 1.8 + t2),
              sin(w.x * 1.9 + t1 * 0.9) * cos(w.y * 2.1 - t1 * 0.6)
            );
            w += 0.13 * vec3(
              cos(w.z * 4.1 - t1 * 1.4),
              sin(w.x * 3.9 + t1 * 1.2),
              cos(w.y * 4.0 + t2 * 1.5)
            );

            // Two braided silk streams (Rose-Quartz & Champagne-Gold) + luminous confluence caustic
            float sA = w.y + 0.40 * sin(w.x * 2.1 - t1 * 0.7) + 0.28 * cos(w.z * 1.9 + t2);
            float sB = (w.x * 0.80 - w.z * 0.60) + 0.36 * sin(w.y * 2.2 + t1 * 0.6);
            float dRibbon = sqrt(sA * sA + sB * sB);

            float veilA    = exp(-abs(sA) * 11.5);
            float veilB    = exp(-abs(sB) * 13.0);
            float caustic  = exp(-dRibbon * 15.0);
            float filament = exp(-dRibbon * 30.0);

            float satinWave = 0.5 + 0.5 * sin(w.x * 2.8 + w.z * 2.2 - t1 * 0.85);
            // Rich inner mantle illumination without washing out the dark obsidian crystal
            float ringLight = exp(-pow(rNorm - 0.62, 2.0) * 14.0);
            float heartGlow = (0.35 * exp(-rNorm * rNorm * 4.5) + 0.65 * ringLight) * (0.90 + 0.10 * sin(uTime * 1.05));

            float clickBoost = 0.0;
            if (uClickWave > 0.001) {
              float waveFront = (1.0 - uClickWave) * 0.96;
              clickBoost = exp(-abs(rNorm - waveFront) * 14.0) * uClickWave * 1.45;
            }

            float prism = clamp(dot(dispVec, w) * (3.2 * s), -0.24, 0.24);
            vec3 prismShift = vec3(1.0 + prism, 1.0, 1.0 - prism);

            vec3 shadowSilk = vec3(0.055, 0.010, 0.036);
            vec3 roseQuartz = vec3(0.95, 0.28, 0.58);
            vec3 moltenGold = vec3(1.00, 0.72, 0.24);
            vec3 pearlCore  = vec3(1.00, 0.92, 0.76);

            vec3 veilTint = mix(shadowSilk, roseQuartz, 0.22 + 0.78 * satinWave);
            veilTint = mix(veilTint, moltenGold, clamp(caustic * 0.88 + heartGlow * 0.25, 0.0, 1.0));

            vec3 emission = (
              veilTint * (veilA * 0.82 + veilB * 0.62) * (0.48 + 0.85 * heartGlow) +
              moltenGold * caustic * (1.20 + clickBoost) +
              pearlCore * filament * (0.95 + clickBoost * 0.85)
            ) * prismShift * radialEnv;

            // Strong front-to-back Beer-Lambert self-occlusion: deep smoked obsidian glass between silk ribbons
            float silkDensity = (veilA * 0.68 + veilB * 0.52 + caustic * 0.65) * radialEnv;
            float darkMedium  = (0.72 + 0.68 * smoothstep(0.10, 0.60, abs(sA - 0.20))) * shellStrength;
            float sigmaT      = silkDensity * mix(1.15, 2.55, mSmooth) + darkMedium * 1.15;

            float stepTrans = exp(-sigmaT * dt);
            interiorCol += emission * transmittance * (1.0 - stepTrans) * 1.75;
            transmittance *= stepTrans;

            if (transmittance < 0.025) break;
          }

          // Equatorial Center Shadow Pocket: deep smoked obsidian right behind white Hero typography
          vec2 pocketUv = uv - vec2(0.0, isPortrait ? 0.04 : 0.02);
          float centerPocket = mix(0.24, 1.0, smoothstep(0.05, 0.30, length(pocketUv)));
          interiorCol *= mix(1.0, centerPocket, shellStrength);

          vec3 backReflCol = mix(vec3(0.92, 0.36, 0.62), vec3(1.0, 0.74, 0.36), 0.5)
                           * backCrescent * transmittance * 0.22 * shellStrength;

          float shellShock = (uClickWave > 0.001)
            ? exp(-abs(0.92 - (1.0 - uClickWave)) * 9.0) * uClickWave * pow(1.0 - NdotV, 2.5)
            : 0.0;

          vec3 sphereComposite =
            bgCol * glassTrans * (1.0 - F * shellStrength) +
            crystalBody * (1.0 - glassTrans) * shellStrength +
            interiorCol * mix(0.28, 1.18 * (1.0 - 0.40 * F), mSmooth) +
            backReflCol +
            (surfaceReflections + vec3(1.0, 0.86, 0.56) * shellShock * 0.88) * shellStrength;

          finalCol = mix(bgCol, sphereComposite, edgeAA);
        }

        // Tight atmospheric rose-gold breather halo around the Hero sphere
        float halo = exp(-max(imp - R, 0.0) * 5.2) * smoothstep(R * 1.65, R * 0.85, imp) * 0.095 * shellStrength;
        vec3 haloCol = mix(vec3(0.90, 0.38, 0.62), vec3(0.96, 0.72, 0.32), 0.5 + 0.5 * sin(uTime * 0.30));
        finalCol += haloCol * halo;

        // Filmic ACES-like tone mapping: deep smoked obsidian blacks + luminous jewel highlights
        finalCol = (finalCol * (2.25 * finalCol + 0.03)) / (finalCol * (2.15 * finalCol + 0.56) + 0.06);
        finalCol = pow(clamp(finalCol, 0.0, 1.0), vec3(0.98));

        // 1-LSB IGN output dithering (eliminates 8-bit dark-velvet gradient banding)
        finalCol = clamp(finalCol + (ign - 0.5) / 255.0, 0.0, 1.0);

        gl_FragColor = vec4(finalCol, 1.0);
      }
    `;

    const uniforms = {
      uTime: { value: 36.0 },
      uResolution: { value: new THREE.Vector2(width, height) },
      uMouse: { value: new THREE.Vector2(0, 0) },
      uMorph: { value: isHero ? 1.0 : 0.0 },
      uClickWave: { value: 0.0 },
    };

    const shaderMaterial = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms,
      depthTest: false,
      depthWrite: false,
    });

    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shaderMaterial);
    quad.frustumCulled = false;
    quad.renderOrder = -10;
    scene.add(quad);

    // =========================================================================
    // SINGLE MERGED DRAW-CALL STARDUST (150 pts: blush rose + champagne gold)
    // =========================================================================
    const sparkTex = createProceduralSparkTexture();
    const dustCount = 150;
    const dustGeo = new THREE.BufferGeometry();
    const positions = new Float32Array(dustCount * 3);
    const colors = new Float32Array(dustCount * 3);
    const roseColor = new THREE.Color(0xf9a8d4);
    const goldColor = new THREE.Color(0xfcd34d);

    for (let i = 0; i < dustCount; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 72;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 72;
      // Keep clear of camera plane so additive sprites never bloat overdraw
      const z = (Math.random() - 0.5) * 64;
      positions[i * 3 + 2] = Math.abs(z - 50) < 10 ? z - 16 : z;

      const c = i % 2 === 0 ? roseColor : goldColor;
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    dustGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const dustMat = new THREE.PointsMaterial({
      size: 0.48,
      map: sparkTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.40,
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

    const handleMouseMove = (e: MouseEvent) => {
      if (!interactive) return;
      mouseTarget.x = e.clientX - window.innerWidth / 2;
      mouseTarget.y = e.clientY - window.innerHeight / 2;
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!interactive || !e.touches[0]) return;
      mouseTarget.x = e.touches[0].clientX - window.innerWidth / 2;
      mouseTarget.y = e.touches[0].clientY - window.innerHeight / 2;
    };

    const handlePointerDown = () => {
      if (!interactive || !isHeroRef.current) return;
      uniforms.uClickWave.value = 1.0;
    };

    const syncResolution = (w: number, h: number) => {
      const dpr = calcDpr(w, h);
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h);
      uniforms.uResolution.value.set(w * dpr, h * dpr);
    };

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      camera.aspect = w / Math.max(h, 1);
      camera.updateProjectionMatrix();
      syncResolution(w, h);
    };

    syncResolution(width, height);

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    window.addEventListener('resize', handleResize);

    const clock = new THREE.Clock();
    let animationFrameId = 0;
    let isHidden = document.hidden;
    let lastRenderMs = 0;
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

      const isSettledInner = !isHeroRef.current && uniforms.uMorph.value < 0.012;
      if (isSettledInner) {
        // Exact 30.0 FPS throttle on settled inner tabs (every 2nd VSync on 60Hz)
        if (lastRenderMs > 0 && nowMs - lastRenderMs < 31.0) return;
        lastRenderMs = nowMs;
      } else if (lastRenderMs > 0) {
        // Drift-compensated 60.0 FPS lock (hits every VSync on 60Hz, every 2nd on 120Hz)
        const deltaMs = nowMs - lastRenderMs;
        if (deltaMs < HERO_FRAME_MS - 2.0) return;
        lastRenderMs = nowMs - (deltaMs % HERO_FRAME_MS);
      } else {
        lastRenderMs = nowMs;
      }

      const d = Math.min(clock.getDelta(), 0.1);
      uniforms.uTime.value += d;

      if (uniforms.uClickWave.value > 0.001) {
        uniforms.uClickWave.value = Math.max(0.0, uniforms.uClickWave.value - d * 1.15);
      }

      uniforms.uMouse.value.x += (mouseTarget.x - uniforms.uMouse.value.x) * 0.055;
      uniforms.uMouse.value.y += (mouseTarget.y - uniforms.uMouse.value.y) * 0.055;

      const targetMorph = isHeroRef.current ? 1.0 : 0.0;
      uniforms.uMorph.value += (targetMorph - uniforms.uMorph.value) * 0.06;

      const t = uniforms.uTime.value;
      dust.rotation.z = -0.018 * t;
      dust.rotation.y = 0.012 * t;
      dust.scale.setScalar(1.0 + (1.0 - uniforms.uMorph.value) * 0.34);

      camera.position.x += (-mouseTarget.x * 0.006 - camera.position.x) * 0.05;
      camera.position.y += (mouseTarget.y * 0.006 - camera.position.y) * 0.05;

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(animationFrameId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('resize', handleResize);

      quad.geometry.dispose();
      shaderMaterial.dispose();
      dustGeo.dispose();
      dustMat.dispose();
      sparkTex.dispose();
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
          isHero ? 'opacity-0 bg-transparent' : 'opacity-100 bg-[#050408]/76'
        }`}
      />
    </div>
  );
};

export default LITOrbCanvas;
