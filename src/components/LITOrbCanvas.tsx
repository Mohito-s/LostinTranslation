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
 * Original 100% procedural "Quantum Crystal Core" WebGL canvas for LostInTranslation.
 *
 * - Hero (`isHero = true`): ultra-clear optical obsidian crystal sphere (`edgeAA` sub-pixel
 *   anti-aliased silhouette, zero holes, zero jagged teeth) enclosing a multi-layered nested
 *   3D Schoen-Gyroid + harmonic filigree lattice with directional-derivative 3D relief shadows,
 *   deep obsidian Beer-Lambert cavities, blush rose-quartz membranes, and champagne-gold veins.
 * - Inner tabs (`isHero = false`): smooth melt & unwrap dissolve transition into the calm,
 *   low-key velvet obsidian backdrop (0 raymarch steps once settled, silent GPU).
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
    // QUANTUM CRYSTAL CORE — NESTED 3D VOLUMETRIC LATTICE INSIDE CLEAR CRYSTAL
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
      uniform float uMorph;     // 1.0 = Hero Quantum Crystal Core, 0.0 = Dissolved velvet veil
      uniform float uClickWave; // Decaying resonance pulse on pointer click/tap

      mat2 rot2(float a) {
        float c = cos(a);
        float s = sin(a);
        return mat2(c, -s, s, c);
      }

      // 100% original nested 3D minimal-surface crystal lattice (zero Swiss cheese holes!)
      float crystalField(vec3 q, float freq, float t) {
        vec3 p1 = q * freq + vec3(0.0, t * 0.24, -t * 0.17);
        float g1 = dot(sin(p1), cos(p1.yzx));

        // Counter-drifting harmonic filigree for nested 3D crystalline chambers
        vec3 p2 = q * (freq * 1.92) + vec3(-t * 0.31, t * 0.19, t * 0.22);
        float g2 = dot(sin(p2), cos(p2.yzx));

        float mainMembrane = abs(g1) / freq;
        float fineFiligree = abs(g2) / (freq * 1.92);
        return min(mainMembrane, fineFiligree * 1.28 + 0.012);
      }

      void main() {
        float minDim = max(min(uResolution.x, uResolution.y), 1.0);
        float aspect = uResolution.x / max(uResolution.y, 1.0);
        bool isPortrait = aspect < 0.82;

        float m = clamp(uMorph, 0.0, 1.0);
        float mSmooth = smoothstep(0.0, 1.0, m);
        float shellStrength = smoothstep(0.10, 0.95, m);

        // Aspect-normalized coordinates with balanced framing
        vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution.xy) / minDim;
        if (isPortrait) {
          uv.y += 0.02 * mSmooth;
        } else {
          uv.y += 0.025 * mSmooth;
        }

        vec2 mouseN = uMouse / max(uResolution.xy, vec2(1.0));

        // Lightweight IGN only for final 1-LSB 8-bit dark-gradient anti-banding
        float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

        // 1. Calm Velvet Obsidian Backdrop (preserved from previous build)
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

        // Zero-raymarch analytical 2D silk shimmer when settled on inner tabs
        if (m < 0.012) {
          float w1 = sin(bgUv.x * 2.9 + uTime * 0.16 + 0.7 * cos(bgUv.y * 2.1 - uTime * 0.12));
          float w2 = cos(bgUv.y * 2.6 - uTime * 0.14 + 0.7 * sin(bgUv.x * 2.2 + uTime * 0.10));
          float ribbonA = exp(-abs(w1 + 0.35 * w2) * 3.2);
          float ribbonB = exp(-abs(w2 - 0.35 * w1) * 3.6);
          bgCol += vec3(0.11, 0.032, 0.068) * ribbonA + vec3(0.10, 0.062, 0.022) * ribbonB;
        }

        // 2. Analytical Ray-Sphere Setup (Intact Silhouette, 0 Steps Outside)
        float fovScale = isPortrait ? 1.18 : 1.0;
        float focal = 1.38;
        vec3 rd = normalize(vec3(uv * fovScale, -focal));

        float heroCamDist = isPortrait ? 3.04 : 3.74;
        float camDist = mix(3.68, heroCamDist, mSmooth) + sin(uTime * 0.30) * 0.03 * m;
        vec3 ro = vec3(-mouseN.x * 0.22, mouseN.y * 0.16, 0.0) * mix(0.35, 1.0, mSmooth);
        ro.z = camDist;

        // Expanding radius: bold ~68% height crystal orb on Hero -> full-screen veil on inner tabs
        float R = mix(2.94, 1.00 + 0.008 * sin(uTime * 0.65), pow(mSmooth, 0.75));

        float tca = -dot(ro, rd);
        vec3 qc = ro + rd * tca;
        float imp = length(qc);
        float pxWorld = (fovScale * max(tca, 0.5)) / (focal * minDim);

        // Silky 1.5px analytical anti-aliasing around the intact sphere horizon
        float edgeAA = 1.0 - smoothstep(R - 0.75 * pxWorld, R + 0.75 * pxWorld, imp);

        vec3 finalCol = bgCol;

        // 3. Evaluate Crystal Shell & Deep 3D Interior ONLY Inside Sphere Silhouette
        if (edgeAA > 0.001 && m >= 0.012) {
          float impClamped = min(imp, R * 0.9998);
          float h = sqrt(max(R * R - impClamped * impClamped, 0.0));
          vec3 N = normalize(ro + rd * (tca - h));
          vec3 pEntry = N * R;

          // Subtle optical crystal refraction
          float eta = mix(1.0, 1.0 / 1.42, shellStrength);
          vec3 rd_in = normalize(refract(rd, N, eta));
          float chordIn = max(-2.0 * R * dot(N, rd_in), 0.001);

          vec3 V = -rd;
          float NdotV = clamp(dot(N, V), 0.0, 1.0);
          float rimWide  = pow(1.0 - NdotV, 4.8);
          float rimRazor = pow(1.0 - NdotV, 11.0);

          vec3 R_refl = reflect(rd, N);
          vec3 keyLightDir = normalize(vec3(0.55, 0.72, 0.42));
          float pinSpec = pow(max(dot(R_refl, keyLightDir), 0.0), 96.0) * 0.42;

          // Ultra-clear optical shell: razor Fresnel edge only, NO milky blobs blocking the 3D depth!
          float blMask = clamp(dot(N, normalize(vec3(-0.74, -0.56, 0.37))) * 0.5 + 0.5, 0.0, 1.0);
          float trMask = clamp(dot(N, normalize(vec3( 0.64,  0.62, 0.45))) * 0.5 + 0.5, 0.0, 1.0);

          vec3 shellReflections = (
            vec3(0.96, 0.40, 0.68) * (rimWide * blMask * 0.72) +
            vec3(1.00, 0.78, 0.38) * (rimWide * trMask * 0.58) +
            vec3(1.00, 0.92, 0.84) * (rimRazor * 0.68 + pinSpec)
          ) * shellStrength;

          // Object-space rotation & light vector for directional derivative 3D relief shadowing
          float rotY = uTime * 0.18 + mouseN.x * 0.72;
          float rotX = uTime * 0.10 - mouseN.y * 0.48;
          mat2 mRotY = rot2(rotY);
          mat2 mRotX = rot2(rotX);

          vec3 lightDirObj = keyLightDir;
          lightDirObj.xz *= mRotY;
          lightDirObj.yz *= mRotX;
          lightDirObj = normalize(lightDirObj);

          float breath = 0.5 + 0.5 * sin(uTime * 0.22);
          float freq = mix(2.4, 6.2 + 3.4 * breath, mSmooth);

          // 4. Deep 3D Volumetric Quantum Crystal Core (34 uniform steps Hero, 12 dissolving)
          const int STEPS = 34;
          float dt = chordIn / float(STEPS);
          vec3 interiorCol = vec3(0.0);
          float transmittance = 1.0;

          float swirlAmt = mix(0.95, 0.42, mSmooth);
          float swirlPhase = sin(uTime * 0.25) * 0.18;

          for (int i = 0; i < STEPS; i++) {
            if (m < 0.15 && i >= 12) break;

            // Uniform midpoint sampling -> zero grain/stipple, silky crystalline arches
            float s = (float(i) + 0.5) * dt;
            vec3 pWorld = pEntry + rd_in * s;
            float rNorm = length(pWorld) / R;

            // Keep lattice smoothly enclosed inside the intact outer crystal horizon
            float radialEnv = mix(
              smoothstep(1.08, 0.28, rNorm),
              smoothstep(0.99, 0.80, rNorm),
              shellStrength
            );

            vec3 q = (pWorld / max(R, 1.0)) * mix(1.9, 1.0, mSmooth);
            q.xz *= mRotY;
            q.yz *= mRotX;
            q.xz *= rot2(q.y * swirlAmt + swirlPhase);

            float d = crystalField(q, freq, uTime);
            // IQ Directional Derivative 3D Relief Shadowing (+1 tap -> sculptural lit vs shadowed facets!)
            float dLight = crystalField(q + lightDirObj * 0.042, freq, uTime);
            float relief = clamp((dLight - d) * 14.0, -0.55, 1.0);
            float litFactor = clamp(0.5 + 0.5 * relief, 0.0, 1.0);

            // Dual-scale luminous membranes & razor filigree veins
            float ridge = exp(-d * mix(14.0, 34.0, mSmooth));
            float fineGlow = exp(-d * mix(28.0, 68.0, mSmooth));

            // Glowing warm inner heart illuminating deep chambers from within
            float corePulse = exp(-rNorm * rNorm * 3.2) * (0.90 + 0.10 * sin(uTime * 1.1));

            // Depth/phase color weave: shadowed plum-obsidian -> blush rose-quartz -> champagne gold -> pearl crest
            float phase = 0.5 + 0.5 * sin(rNorm * 5.2 - uTime * 0.65 + q.x * 2.1 - q.y * 1.8);
            vec3 shadowObsidian = vec3(0.06, 0.015, 0.045);
            vec3 roseQuartz     = vec3(0.96, 0.38, 0.64);
            vec3 champagneGold  = vec3(1.00, 0.76, 0.30);
            vec3 pearlCrest     = vec3(1.00, 0.94, 0.84);

            vec3 archTint = mix(roseQuartz, champagneGold, smoothstep(0.22, 0.82, phase + 0.35 * corePulse));
            vec3 facetCol = mix(shadowObsidian, archTint, litFactor);

            // Click resonance wave traveling outward through the 3D crystal chambers
            float clickBoost = 0.0;
            if (uClickWave > 0.001) {
              float waveFront = (1.0 - uClickWave) * 0.98;
              clickBoost = exp(-abs(rNorm - waveFront) * 14.0) * uClickWave * 1.65;
            }

            vec3 emission = (
              facetCol * ridge * (0.92 + 0.85 * corePulse) +
              pearlCrest * fineGlow * max(relief, 0.0) * (0.95 + 0.65 * corePulse) +
              champagneGold * ridge * clickBoost
            ) * radialEnv;

            // Strong front-to-back Beer-Lambert self-occlusion: front crystal layers shadow deeper chambers
            float sigmaT = ridge * mix(1.4, 4.6, mSmooth) + 0.55 * shellStrength;
            float stepTrans = exp(-sigmaT * dt);

            interiorCol += emission * transmittance * (1.0 - stepTrans) * 1.55;
            transmittance *= stepTrans;

            if (transmittance < 0.02) break;
          }

          // Smart center contrast balance: preserves all 3D chambers while keeping white Hero text crisp
          float centerBalance = mix(0.56, 1.0, smoothstep(0.06, 0.34, length(uv)));
          interiorCol *= mix(1.0, centerBalance, shellStrength);

          // Deep obsidian core behind transparent cavities + subtle inner glass glow
          vec3 coreBackdrop = bgCol * exp(-1.15 * shellStrength) * transmittance;
          vec3 heartHalo = mix(vec3(0.92, 0.34, 0.60), vec3(1.00, 0.72, 0.26), 0.55)
                         * exp(-impClamped * impClamped * 4.5) * 0.14 * shellStrength * transmittance;

          float shellShock = (uClickWave > 0.001)
            ? exp(-abs(0.92 - (1.0 - uClickWave)) * 9.0) * uClickWave * pow(1.0 - NdotV, 2.5)
            : 0.0;

          vec3 sphereComposite =
            coreBackdrop +
            heartHalo +
            interiorCol * mix(0.28, 1.15, mSmooth) +
            shellReflections +
            vec3(1.0, 0.86, 0.56) * shellShock * 0.85 * shellStrength;

          finalCol = mix(bgCol, sphereComposite, edgeAA);
        }

        // Subtle outer rose-gold atmospheric breather halo strictly hugging the Hero sphere
        float halo = exp(-max(imp - R, 0.0) * 5.0) * smoothstep(R * 1.65, R * 0.85, imp) * 0.11 * shellStrength;
        vec3 haloCol = mix(vec3(0.92, 0.38, 0.64), vec3(0.98, 0.74, 0.32), 0.5 + 0.5 * sin(uTime * 0.30));
        finalCol += haloCol * halo;

        // Filmic ACES-like tone mapping: deep obsidian shadows & rich luminous rose-gold highlights
        finalCol = (finalCol * (2.25 * finalCol + 0.03)) / (finalCol * (2.15 * finalCol + 0.56) + 0.06);
        finalCol = pow(clamp(finalCol, 0.0, 1.0), vec3(0.98));

        // 1-LSB output dithering eliminates 8-bit banding on dark obsidian gradients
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
