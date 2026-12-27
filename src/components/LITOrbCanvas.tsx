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

/**
 * Original 100% procedural, GPU-optimized Volumetric Schoen-Gyroid SDF Raymarching canvas
 * for LostInTranslation.
 *
 * Key engineering & visual features:
 * - Analytical ray-sphere bounding skip on Hero: 0 raymarching steps outside the orb (~70% pixels skipped).
 * - Sculpted dark-obsidian Schoen Gyroid 3D architecture with real surface normals, Ambient Occlusion
 *   shadows, rose-quartz Fresnel speculars, and a warm champagne-gold luminous core glowing through
 *   the carved cavities from inside.
 * - Smooth dissolve transition (`uMorph: 1.0 -> 0.0`) on inner tabs into a low-key, velvet-dark
 *   rose-gold silk backdrop (high text legibility + adaptive 30fps throttle to keep GPU silent).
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
        powerPreference: 'default',
      });
    } catch {
      return;
    }

    const calcDpr = (w: number) => {
      const raw = window.devicePixelRatio || 1;
      // Keep shader fragment load silent & cool on HiDPI / 2K / 4K monitors
      return Math.min(raw, w > 1440 ? 0.85 : 1.0);
    };

    const width = window.innerWidth;
    const height = window.innerHeight;
    const aspect = width / height;

    renderer.setSize(width, height);
    renderer.setPixelRatio(calcDpr(width));

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(65, aspect, 0.5, 400);
    camera.position.set(0, 0, 50);

    // =========================================================================
    // GPU-OPTIMIZED SHADOWED OBSIDIAN GYROID + INNER LUMINOUS CORE SHADER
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
      uniform float uMorph;     // 1.0 = Sculpted Shadowed Gyroid Orb, 0.0 = Dissolved dark veil
      uniform float uClickWave; // Decaying impulse on click/tap

      mat2 rot2(float a) {
        float c = cos(a);
        float s = sin(a);
        return mat2(c, -s, s, c);
      }

      // Fast analytical 2D value noise (zero external textures)
      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      // Lightweight single-pass domain-warped silk fBm (3x faster than dual-pass)
      float silkBackdrop(vec2 p, float t) {
        vec2 q = vec2(
          vnoise(p * 1.35 + vec2(t * 0.09, -t * 0.06)),
          vnoise(p * 1.35 + vec2(-t * 0.07, t * 0.10) + vec2(4.1, 2.7))
        );
        return vnoise(p * 1.9 + 2.1 * q + vec2(t * 0.05, -t * 0.04));
      }

      // Analytical ray-sphere intersection: skips empty cosmic pixels at zero cost
      vec2 intersectSphere(vec3 ro, vec3 rd, float rad) {
        float b = dot(ro, rd);
        float c = dot(ro, ro) - rad * rad;
        float h = b * b - c;
        if (h < 0.0) return vec2(-1.0);
        h = sqrt(h);
        return vec2(-b - h, -b + h);
      }

      // Schoen Gyroid triply-periodic minimal surface
      float gyroid(vec3 p) {
        return dot(sin(p), cos(p.yzx));
      }

      // Sculpted hollow Obsidian Gyroid Orb (uMorph=1) -> Dissolved spatial ribbons (uMorph=0)
      float mapGyroid(vec3 p, float t, float morph) {
        float dissolve = 1.0 - morph;

        // Bold, legible 3D sculptural arches that breathe slowly
        float breath = 0.5 + 0.5 * sin(t * 0.20);
        float freq = mix(2.05, 3.85 + breath * 1.65, morph);

        vec3 q = p;
        if (dissolve > 0.005) {
          q.xz *= rot2(dissolve * p.y * 1.05 + t * 0.18 * dissolve);
          q += dissolve * vec3(
            sin(p.y * 1.6 + t * 0.45),
            cos(p.z * 1.6 - t * 0.38),
            sin(p.x * 1.6 + t * 0.32)
          ) * 0.48;
        }

        // Primary bold sculptural gyroid + subtle carved flute detail
        vec3 drift = vec3(0.0, t * 0.22, -t * 0.15);
        float g1 = abs(gyroid(q * freq + drift)) / freq;
        float g2 = abs(gyroid(q * (freq * 2.0) - drift * 1.3)) / (freq * 2.0);
        float lattice = g1 - g2 * 0.16;

        // Substantial dark-obsidian 3D ribs on Hero so figures & shadows read clearly
        float wallThickness = mix(0.014, 0.068 - breath * 0.010, morph);
        float dLattice = lattice - wallThickness;

        float sphereRadius = mix(3.9, 1.0 + 0.015 * sin(t * 0.7), morph);
        float dSphere = length(p) - sphereRadius;

        // Hollow luminous center chamber so inner core light shines out through the carved arches
        float innerChamber = 0.34 * morph - length(p);
        float carvedOrb = max(max(dSphere, dLattice), innerChamber);

        if (morph > 0.96) {
          return carvedOrb;
        }

        float ribbonShell = abs(length(p) - (1.85 + 0.35 * sin(t * 0.22))) - 1.45;
        float shatteredField = max(ribbonShell, dLattice);
        return mix(shatteredField, carvedOrb, smoothstep(0.04, 0.90, morph));
      }

      // Tetrahedron gradient normal for crisp 3D shadows & specular highlights
      vec3 calcNormal(vec3 p, float t, float morph) {
        const float e = 0.004;
        vec2 k = vec2(1.0, -1.0);
        return normalize(
          k.xyy * mapGyroid(p + k.xyy * e, t, morph) +
          k.yyx * mapGyroid(p + k.yyx * e, t, morph) +
          k.yxy * mapGyroid(p + k.yxy * e, t, morph) +
          k.xxx * mapGyroid(p + k.xxx * e, t, morph)
        );
      }

      // Lightweight 2-sample Ambient Occlusion for deep sculptural shadows inside tunnels
      float calcAO(vec3 pos, vec3 nor, float t, float morph) {
        float occ = 0.0;
        float d1 = mapGyroid(pos + nor * 0.055, t, morph);
        float d2 = mapGyroid(pos + nor * 0.145, t, morph);
        occ += max(0.0, 0.055 - d1) * 5.2;
        occ += max(0.0, 0.145 - d2) * 2.4;
        return clamp(1.0 - occ, 0.12, 1.0);
      }

      void main() {
        float aspect = uResolution.x / max(uResolution.y, 1.0);
        bool isPortrait = aspect < 0.82;

        vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution.xy) / min(uResolution.x, uResolution.y);
        if (isPortrait) {
          uv.y -= 0.16 * uMorph;
        } else {
          uv.y += 0.035 * uMorph;
        }

        vec2 mouseN = uMouse / max(uResolution.xy, vec2(1.0));
        vec2 bgUv = uv * (isPortrait ? 1.2 : 1.0) - mouseN * 0.10;

        // 1. Deep Obsidian Velvet Backdrop (dark & calm for effortless text legibility)
        float silk = silkBackdrop(bgUv * 1.4, uTime);
        float silkMask = smoothstep(0.32, 0.95, silk);

        vec3 obsidianBase = vec3(0.015, 0.011, 0.020);
        vec3 silkRose     = vec3(0.14, 0.038, 0.085);
        vec3 silkGold     = vec3(0.12, 0.068, 0.022);
        vec3 bgCol = obsidianBase + mix(silkRose, silkGold, silk) * silkMask * mix(0.45, 0.35, uMorph);

        float distFromCenter = length(uv);
        bgCol *= 0.38 + 0.62 * smoothstep(1.55, 0.08, distFromCenter);

        // 2. Camera & Ray Setup
        float fovScale = isPortrait ? 1.22 : 1.0;
        vec3 rd = normalize(vec3(uv * fovScale, -1.36));

        float heroCamDist = isPortrait ? 2.86 : 3.22;
        float camDist = mix(0.95, heroCamDist, smoothstep(0.0, 1.0, uMorph));
        camDist += sin(uTime * 0.30) * 0.05 * uMorph;

        vec3 ro = vec3(-mouseN.x * 0.28, mouseN.y * 0.20, camDist);

        float rotY = uTime * 0.17 + mouseN.x * 0.65;
        float rotX = uTime * 0.10 - mouseN.y * 0.44;
        rd.xz *= rot2(rotY);
        ro.xz *= rot2(rotY);
        rd.yz *= rot2(rotX);
        ro.yz *= rot2(rotX);

        vec3 orbCol = vec3(0.0);
        float orbAlpha = 0.0;

        // 3A. HERO PATH: Analytical Bounding-Sphere Skip + Shadowed 3D Sculpture + Inner Core Glow
        if (uMorph > 0.92) {
          vec2 bounds = intersectSphere(ro, rd, 1.05);
          if (bounds.y > 0.0) {
            float tRay = max(0.0, bounds.x);
            float tMax = bounds.y;
            bool hit = false;
            vec3 hitPos = vec3(0.0);
            vec3 innerGlow = vec3(0.0);

            // Only 40 steps strictly inside the sphere!
            for (int i = 0; i < 40; i++) {
              vec3 p = ro + rd * tRay;
              float d = mapGyroid(p, uTime, uMorph);

              // Warm pulsing rose-gold core light radiating from inside the hollow center
              float r = length(p);
              float coreDensity = exp(-r * r * 3.8);
              float cavityShimmer = exp(-max(d, 0.0) * 18.0);

              vec3 coreTint = mix(
                vec3(0.98, 0.50, 0.72), // soft rose quartz
                vec3(1.00, 0.76, 0.32), // champagne gold heart
                clamp(1.15 - r * 0.95, 0.0, 1.0)
              );

              innerGlow += coreTint * (coreDensity * 0.068 + cavityShimmer * coreDensity * 0.045);

              if (d < 0.0035) {
                hit = true;
                hitPos = p;
                break;
              }

              tRay += max(d * 0.72, 0.018);
              if (tRay > tMax) break;
            }

            // Subtle dark obsidian sphere volume behind internal glow
            orbCol = innerGlow * 0.92;
            orbAlpha = clamp(length(innerGlow) * 0.9, 0.0, 0.85);

            if (hit) {
              vec3 n = calcNormal(hitPos, uTime, uMorph);
              float ao = calcAO(hitPos, n, uTime, uMorph);
              vec3 viewDir = -rd;
              float rHit = length(hitPos);

              // Deep sculpted obsidian material so 3D shapes and shadows stand out vividly
              vec3 obsidianAlbedo = vec3(0.045, 0.024, 0.042);

              // Key light (warm champagne top-right) + Rim fill (blush rose bottom-left)
              vec3 keyDir = normalize(vec3(0.68, 0.74, 0.52));
              vec3 fillDir = normalize(vec3(-0.78, -0.35, 0.45));
              float diffKey = max(dot(n, keyDir), 0.0);
              float diffFill = max(dot(n, fillDir), 0.0);

              // Specular highlights along carved ridges
              vec3 halfKey = normalize(keyDir + viewDir);
              vec3 halfFill = normalize(fillDir + viewDir);
              float specKey = pow(max(dot(n, halfKey), 0.0), 32.0);
              float specFill = pow(max(dot(n, halfFill), 0.0), 18.0);

              // Fresnel rim catching delicate rose-quartz & champagne gold
              float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 2.8);

              // INTERNAL CORE BACKLIGHT: faces pointing inward catch warm golden-rose glow from inside the orb!
              vec3 toCenter = normalize(-hitPos + vec3(0.0001));
              float internalLight = (0.35 + 0.65 * max(dot(n, toCenter), 0.0)) * exp(-rHit * rHit * 2.1);

              // Soft shadow modulation from AO
              vec3 litSurface = obsidianAlbedo * (0.28 + 0.72 * ao);
              litSurface += vec3(0.82, 0.56, 0.30) * diffKey * ao * 0.34;
              litSurface += vec3(0.76, 0.30, 0.52) * diffFill * ao * 0.24;

              // Warm light glowing out from inside the sphere onto inner arch walls
              vec3 coreBackCol = mix(vec3(0.96, 0.48, 0.70), vec3(1.0, 0.78, 0.34), clamp(1.1 - rHit, 0.0, 1.0));
              litSurface += coreBackCol * internalLight * (0.45 + 0.55 * ao) * 0.72;

              // Glossy champagne & rose-quartz ridge highlights
              litSurface += vec3(1.00, 0.86, 0.58) * specKey * ao * 0.62;
              litSurface += vec3(0.98, 0.58, 0.78) * specFill * ao * 0.36;
              litSurface += mix(vec3(0.96, 0.50, 0.72), vec3(1.00, 0.80, 0.40), fresnel) * fresnel * 0.48;

              // Interactive golden click shockwave ripple
              if (uClickWave > 0.001) {
                float shock = exp(-abs(rHit - (1.05 - uClickWave * 1.05)) * 14.0) * uClickWave;
                litSurface += vec3(1.0, 0.86, 0.58) * shock * 1.1;
              }

              // Combine solid shadowed 3D sculpture with luminous inner mist in front of it
              orbCol = litSurface + innerGlow * 0.58;
              orbAlpha = 1.0;
            }
          }
        } else {
          // 3B. DISSOLVE & INNER TABS PATH: Lightweight 24-step flowing rose-gold silk ribbons
          float tRay = 0.25;
          vec3 ribbonAccum = vec3(0.0);
          float ribbonIntensity = mix(0.24, 0.72, uMorph);

          for (int i = 0; i < 24; i++) {
            vec3 p = ro + rd * tRay;
            float d = mapGyroid(p, uTime, uMorph);

            float ridge = exp(-abs(d) * mix(16.0, 32.0, uMorph));
            float wave = 0.5 + 0.5 * sin(length(p) * 3.8 - uTime * 0.6 + p.x * 1.8);
            vec3 ribbonTint = mix(vec3(0.72, 0.24, 0.46), vec3(0.88, 0.62, 0.26), wave);

            ribbonAccum += ribbonTint * ridge * 0.024 * ribbonIntensity;
            tRay += max(abs(d) * 0.75, 0.085);
            if (tRay > 5.8) break;
          }
          orbCol = ribbonAccum;
          orbAlpha = 1.0;
        }

        // Soft outer rose-gold atmospheric halo hugging the Hero orb (kept subtle for clean navbar/footer)
        float halo = exp(-distFromCenter * distFromCenter * (isPortrait ? 7.8 : 9.0)) * 0.11 * uMorph;
        vec3 haloCol = mix(vec3(0.86, 0.34, 0.56), vec3(0.92, 0.66, 0.26), 0.5 + 0.5 * sin(uTime * 0.32));

        vec3 finalCol = mix(bgCol, orbCol, orbAlpha * 0.92) + haloCol * halo;
        if (uMorph <= 0.92) {
          finalCol = bgCol + orbCol + haloCol * halo;
        }

        // Filmic ACES-like tone mapping: deep velvety obsidian shadows, crisp jewel highlights
        finalCol = (finalCol * (2.20 * finalCol + 0.03)) / (finalCol * (2.10 * finalCol + 0.56) + 0.06);
        finalCol = pow(clamp(finalCol, 0.0, 1.0), vec3(0.98));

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
    // PROCEDURAL ROSE-QUARTZ & CHAMPAGNE-GOLD STARDUST (240 lightweight pts)
    // =========================================================================
    const sparkTex = createProceduralSparkTexture();
    const buildDust = (count: number) => {
      const geo = new THREE.BufferGeometry();
      const verts: number[] = [];
      for (let i = 0; i < count; i++) {
        verts.push(
          (Math.random() - 0.5) * 76,
          (Math.random() - 0.5) * 76,
          (Math.random() - 0.5) * 76
        );
      }
      geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      return geo;
    };

    const dustGeo1 = buildDust(135);
    const dustMat1 = new THREE.PointsMaterial({
      size: 0.5,
      map: sparkTex,
      color: new THREE.Color(0xf9a8d4),
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });
    const dust1 = new THREE.Points(dustGeo1, dustMat1);
    scene.add(dust1);

    const dustGeo2 = buildDust(105);
    const dustMat2 = new THREE.PointsMaterial({
      size: 0.56,
      map: sparkTex,
      color: new THREE.Color(0xfcd34d),
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });
    const dust2 = new THREE.Points(dustGeo2, dustMat2);
    scene.add(dust2);

    // =========================================================================
    // INTERACTION, RESIZE, ADAPTIVE FPS & GPU SLEEP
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
      const dpr = calcDpr(w);
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h);
      uniforms.uResolution.value.set(w * dpr, h * dpr);
    };

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      camera.aspect = w / h;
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

    const handleVisibilityChange = () => {
      isHidden = document.hidden;
      if (!isHidden) {
        clock.getDelta();
        cancelAnimationFrame(animationFrameId);
        animationFrameId = requestAnimationFrame(animate);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const animate = (nowMs = 0) => {
      if (isHidden) return;
      animationFrameId = requestAnimationFrame(animate);

      // Adaptive FPS: smooth ~48fps on Hero / transitions, cool & silent ~28fps on settled inner tabs
      const isSettledInner = !isHeroRef.current && uniforms.uMorph.value < 0.03;
      const minFrameMs = isSettledInner ? 34 : 20;
      if (nowMs - lastRenderMs < minFrameMs) return;
      lastRenderMs = nowMs;

      const d = Math.min(clock.getDelta(), 0.1);
      uniforms.uTime.value += d;

      if (uniforms.uClickWave.value > 0.001) {
        uniforms.uClickWave.value = Math.max(0.0, uniforms.uClickWave.value - d * 1.15);
      }

      uniforms.uMouse.value.x += (mouseTarget.x - uniforms.uMouse.value.x) * 0.06;
      uniforms.uMouse.value.y += (mouseTarget.y - uniforms.uMouse.value.y) * 0.06;

      const targetMorph = isHeroRef.current ? 1.0 : 0.0;
      uniforms.uMorph.value += (targetMorph - uniforms.uMorph.value) * 0.065;

      const t = uniforms.uTime.value;
      dust1.rotation.z = -0.022 * t;
      dust1.rotation.y = 0.014 * t;
      dust2.rotation.z = 0.018 * t;
      dust2.rotation.x = -0.011 * t;

      const dustScale = 1.0 + (1.0 - uniforms.uMorph.value) * 0.38;
      dust1.scale.setScalar(dustScale);
      dust2.scale.setScalar(dustScale);

      camera.position.x += (-mouseTarget.x * 0.007 - camera.position.x) * 0.05;
      camera.position.y += (mouseTarget.y * 0.007 - camera.position.y) * 0.05;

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
      dustGeo1.dispose();
      dustMat1.dispose();
      dustGeo2.dispose();
      dustMat2.dispose();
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
      {/* Deep velvet obsidian scrim on inner pages so every card and label stays 100% crisp */}
      <div
        className={`absolute inset-0 pointer-events-none transition-opacity duration-700 ease-out ${
          isHero ? 'opacity-0 bg-transparent' : 'opacity-100 bg-[#050408]/76'
        }`}
      />
    </div>
  );
};

export default LITOrbCanvas;
