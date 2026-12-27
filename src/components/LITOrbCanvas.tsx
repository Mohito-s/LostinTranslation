import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';

interface LITOrbCanvasProps {
  className?: string;
  interactive?: boolean;
  isHero?: boolean;
}

/**
 * Generates a soft luminous radial spark texture procedurally on an offscreen 2D canvas.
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
    grad.addColorStop(0.0, 'rgba(255, 252, 246, 1.0)');
    grad.addColorStop(0.22, 'rgba(255, 206, 224, 0.85)');
    grad.addColorStop(0.55, 'rgba(247, 198, 114, 0.28)');
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Original 100% procedural Volumetric Schoen-Gyroid SDF Raymarching WebGL canvas
 * created exclusively for LostInTranslation.
 *
 * Geometry & Physics:
 * - Hero state (`isHero = true`): carved translucent 3D sphere sculpted by a nested
 *   Schoen Gyroid minimal surface (`dot(sin(p), cos(p.yzx))`) with volumetric cavity
 *   accumulation, analytical surface-normal rim highlights, obsidian core depth,
 *   blush rose-quartz translucency, champagne-gold filaments, and interactive click waves.
 * - Inner tab state (`isHero = false`): the bounding shell unlocks and expands while
 *   the camera glides inside, shattering the gyroid lattice into drifting luminous
 *   rose-gold volumetric ribbons across the cosmic obsidian backdrop.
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
        powerPreference: 'high-performance',
      });
    } catch {
      return;
    }

    const width = window.innerWidth;
    const height = window.innerHeight;
    const aspect = width / height;

    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(65, aspect, 0.5, 400);
    camera.position.set(0, 0, 50);

    // =========================================================================
    // ORIGINAL VOLUMETRIC SCHOEN-GYROID RAYMARCHING & SILK NEBULA SHADER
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
      uniform float uMorph;     // 1.0 = sculpted Hero Gyroid Orb, 0.0 = shattered cosmic veil
      uniform float uClickWave; // decaying impulse on user click/tap

      mat2 rot2(float a) {
        float c = cos(a);
        float s = sin(a);
        return mat2(c, -s, s, c);
      }

      // Analytical 2D hash & smooth value noise (zero external textures)
      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      // Domain-warped cosmic silk fBm (velvety obsidian + rose-gold mist)
      float cosmicSilk(vec2 p, float t) {
        vec2 q = vec2(
          vnoise(p * 1.45 + vec2(t * 0.11, -t * 0.07)),
          vnoise(p * 1.45 + vec2(-t * 0.09, t * 0.13) + vec2(5.2, 1.3))
        );
        vec2 r = vec2(
          vnoise(p * 2.15 + 2.35 * q + vec2(1.7, 9.2) + t * 0.09),
          vnoise(p * 2.15 + 2.35 * q + vec2(8.3, 2.8) - t * 0.08)
        );
        return vnoise(p * 1.85 + 2.1 * r);
      }

      // Schoen Gyroid triply-periodic minimal surface: infinite smooth 3D tunnels
      float gyroid(vec3 p) {
        return dot(sin(p), cos(p.yzx));
      }

      // Sculpted hollow Gyroid Orb (uMorph=1) -> Shattered volumetric ribbons (uMorph=0)
      float mapGyroid(vec3 p, float t, float morph) {
        float dissolve = 1.0 - morph;

        // Breathing harmonic lattice frequency: bold sculpted arches & fine filigree
        float breath = 0.5 + 0.5 * sin(t * 0.22);
        float freq = mix(2.2, 4.8 + breath * 3.4, morph);

        // Unwind & shatter domain distortion when transitioning to inner tabs
        vec3 q = p;
        q.xz *= rot2(dissolve * p.y * 1.15 + t * 0.22 * dissolve);
        q.xy *= rot2(dissolve * p.z * 0.65);
        q += dissolve * vec3(
          sin(p.y * 1.8 + t * 0.55),
          cos(p.z * 1.8 - t * 0.45),
          sin(p.x * 1.8 + t * 0.40)
        ) * 0.55;

        // Primary carved gyroid + secondary harmonic filigree
        vec3 drift1 = vec3(0.0, t * 0.28, -t * 0.19);
        vec3 drift2 = vec3(-t * 0.34, t * 0.15, t * 0.24);
        float g1 = abs(gyroid(q * freq + drift1)) / freq;
        float g2 = abs(gyroid(q * (freq * 2.05) + drift2)) / (freq * 2.05);

        // Combine primary structural ribbons with delicate secondary veins
        float lattice = min(g1, g2 * 1.45 + 0.018);

        // Sculpted obsidian-crystal walls: d <= 0 is solid wall, d > 0 is hollow glowing cavity
        float wallThickness = mix(0.014, 0.036 - breath * 0.008, morph);
        float dLattice = lattice - wallThickness;

        // Bounding sphere smoothly unlocks and expands as orb shatters
        float sphereRadius = mix(4.2, 1.0 + 0.02 * sin(t * 0.8), morph);
        float dSphere = length(p) - sphereRadius;

        // Hollow inner chamber core
        float innerHollow = 0.22 * morph - length(p);

        float carvedOrb = max(max(dSphere, dLattice), innerHollow);

        // On inner tabs, open wide drifting spatial bands across the full viewport
        float ribbonShell = abs(length(p) - (1.85 + 0.45 * sin(t * 0.25))) - 1.55;
        float shatteredField = max(ribbonShell, dLattice);

        return mix(shatteredField, carvedOrb, smoothstep(0.04, 0.88, morph));
      }

      // Fast tetrahedron gradient for crisp 3D Fresnel & specular rim highlights
      vec3 calcNormal(vec3 p, float t, float morph) {
        const float e = 0.0035;
        vec2 k = vec2(1.0, -1.0);
        return normalize(
          k.xyy * mapGyroid(p + k.xyy * e, t, morph) +
          k.yyx * mapGyroid(p + k.yyx * e, t, morph) +
          k.yxy * mapGyroid(p + k.yxy * e, t, morph) +
          k.xxx * mapGyroid(p + k.xxx * e, t, morph)
        );
      }

      // Bespoke Deep Obsidian + Soft Blush Rose-Quartz + Champagne Gold palette
      vec3 paletteColor(vec3 p, float t, float morph, float clickWave) {
        float r = length(p);
        float coreProximity = clamp(1.12 - r * 0.85, 0.0, 1.0);

        vec3 darkRoseObsidian = vec3(0.32, 0.07, 0.17);
        vec3 blushRoseQuartz  = vec3(0.95, 0.46, 0.68);
        vec3 softPinkSilk     = vec3(1.00, 0.72, 0.84);
        vec3 champagneGold    = vec3(0.98, 0.74, 0.30);
        vec3 moltenGoldCore   = vec3(0.96, 0.56, 0.14);

        // Iridescent phase flowing smoothly along 3D gyroid curvature
        float wave = 0.5 + 0.5 * sin(r * 5.0 - t * 0.90 + p.x * 2.5 - p.y * 2.1 + p.z * 1.6);
        float goldFilament = pow(0.5 + 0.5 * cos(p.y * 5.6 + p.z * 5.0 + t * 0.70), 3.6);

        // Outer carved ribs glow rose-quartz & pink silk; deep inner chambers burn champagne gold
        vec3 col = mix(darkRoseObsidian, blushRoseQuartz, smoothstep(0.18, 0.86, wave));
        col = mix(col, softPinkSilk, pow(wave, 2.5) * 0.35);
        col = mix(col, champagneGold, coreProximity * 0.72 + goldFilament * 0.62);
        col += moltenGoldCore * pow(coreProximity, 2.4) * 0.55;

        // Interactive golden shockwave ripple on click/tap
        if (clickWave > 0.001) {
          float shock = exp(-abs(r - (1.15 - clickWave * 1.15)) * 14.0) * clickWave;
          col += vec3(1.0, 0.86, 0.58) * shock * 1.4;
        }

        // Velvety low-key luminescence when dissolved across inner tab backdrops
        return col * mix(0.45, 1.0, morph);
      }

      void main() {
        float aspect = uResolution.x / max(uResolution.y, 1.0);
        bool isPortrait = aspect < 0.82;

        // Aspect-normalized screen coords; gently elevated on portrait mobile so orb crowns the Hero
        vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution.xy) / min(uResolution.x, uResolution.y);
        if (isPortrait) {
          uv.y -= 0.18 * uMorph;
        }

        vec2 mouseN = uMouse / max(uResolution.xy, vec2(1.0));
        vec2 bgUv = uv * (isPortrait ? 1.25 : 1.0) - mouseN * 0.14;

        // 1. Deep Obsidian Velvet + Subtle Rose-Gold Cosmic Silk Backdrop
        float s1 = cosmicSilk(bgUv * 1.35, uTime);
        float s2 = cosmicSilk(bgUv * 2.45 - vec2(uTime * 0.06, -uTime * 0.04), uTime * 1.15);
        float silkMask = smoothstep(0.28, 0.94, s1 * 0.58 + s2 * 0.48);

        vec3 obsidianBase = vec3(0.016, 0.010, 0.022);
        vec3 silkRose     = vec3(0.20, 0.055, 0.12);
        vec3 silkGold     = vec3(0.18, 0.105, 0.035);
        vec3 bgCol = obsidianBase + mix(silkRose, silkGold, s2) * silkMask * mix(0.65, 0.42, uMorph);

        float distFromCenter = length(uv);
        bgCol *= 0.35 + 0.65 * smoothstep(1.55, 0.08, distFromCenter);

        // 2. Volumetric Raymarching Camera Setup
        float fovScale = isPortrait ? 1.24 : 1.0;
        vec3 rd = normalize(vec3(uv * fovScale, -1.35));

        // Framed cleanly inside viewport with generous dark breathing room around navbar & footer
        float heroCamDist = isPortrait ? 2.86 : 3.22;
        float camDist = mix(0.85, heroCamDist, smoothstep(0.0, 1.0, uMorph));
        camDist += sin(uTime * 0.32) * 0.07 * uMorph;

        vec3 ro = vec3(-mouseN.x * 0.30, mouseN.y * 0.22, camDist);

        // Continuous hypnotic 3D orbital rotation + pointer response
        float rotY = uTime * 0.19 + mouseN.x * 0.70;
        float rotX = uTime * 0.11 - mouseN.y * 0.48;
        rd.xz *= rot2(rotY);
        ro.xz *= rot2(rotY);
        rd.yz *= rot2(rotX);
        ro.yz *= rot2(rotX);

        // 3. Physically-Inspired Obsidian Absorption + Luminous Gyroid Edge Integration
        vec3 accum = vec3(0.0);
        float transmittance = 1.0;
        float tRay = 0.0;
        bool hitSurface = false;
        vec3 hitPos = vec3(0.0);

        const int MAX_STEPS = 72;
        for (int i = 0; i < MAX_STEPS; i++) {
          vec3 p = ro + rd * tRay;
          float d = mapGyroid(p, uTime, uMorph);

          // Razor-sharp glowing contour along carved gyroid ridges; dark obsidian cavities stay deep
          float ridgeGlow = exp(-abs(d) * mix(18.0, 44.0, uMorph));
          float depthFade = 1.0 - float(i) / float(MAX_STEPS);

          vec3 volCol = paletteColor(p, uTime, uMorph, uClickWave);

          // Delicate champagne-gold & blush Fresnel ring at outer sphere boundary
          float shellGlow = exp(-abs(length(p) - 1.01) * 26.0) * uMorph;
          volCol += vec3(1.0, 0.78, 0.52) * shellGlow * 0.55;

          float emission = ridgeGlow * mix(0.022, 0.036, uMorph) * (0.45 + 0.55 * depthFade);
          accum += volCol * emission * transmittance;

          // Beer-Lambert obsidian absorption inside solid walls creates jewel-like dark contrast
          if (d < 0.008) {
            transmittance *= mix(0.96, 0.87, uMorph);
          }

          // Record first crisp hit on solid carved lattice for sharp 3D rim/specular accents
          if (!hitSurface && d < 0.0028 && uMorph > 0.15) {
            hitSurface = true;
            hitPos = p;
          }

          float stepSize = d > 0.004 ? d * 0.65 : mix(0.048, 0.028, uMorph);
          tRay += stepSize;
          if (tRay > 7.2 || transmittance < 0.04) break;
        }

        // Subtle dark obsidian sphere silhouette behind the glowing carved lattice (boosts hero text legibility)
        float sphereMask = smoothstep(0.46, 0.36, distFromCenter) * uMorph;
        bgCol *= 1.0 - sphereMask * 0.45;

        // Crisp 3D rim & champagne specular highlight on carved gyroid walls
        vec3 surfaceHighlight = vec3(0.0);
        if (hitSurface) {
          vec3 n = calcNormal(hitPos, uTime, uMorph);
          vec3 viewDir = -rd;
          float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);

          vec3 lightDir1 = normalize(vec3(0.65, 0.80, 0.55));
          vec3 lightDir2 = normalize(vec3(-0.75, -0.45, 0.40));
          float spec1 = pow(max(dot(reflect(-lightDir1, n), viewDir), 0.0), 24.0);
          float spec2 = pow(max(dot(reflect(-lightDir2, n), viewDir), 0.0), 16.0);

          vec3 rimCol = mix(vec3(0.98, 0.52, 0.74), vec3(1.0, 0.80, 0.38), fresnel);
          surfaceHighlight = (rimCol * fresnel * 0.36 + vec3(1.0, 0.88, 0.62) * spec1 * 0.42 + vec3(1.0, 0.62, 0.80) * spec2 * 0.24) * uMorph;
        }

        // Soft rose-gold atmospheric corona strictly hugging the orb
        float corona = exp(-distFromCenter * distFromCenter * (isPortrait ? 7.5 : 8.2)) * 0.11 * uMorph;
        vec3 coronaCol = mix(vec3(0.92, 0.38, 0.62), vec3(0.96, 0.72, 0.30), 0.5 + 0.5 * sin(uTime * 0.35));

        vec3 finalCol = bgCol + coronaCol * corona + accum + surfaceHighlight;

        // Filmic tone mapping calibrated for rich obsidian blacks & luminous jewel highlights
        finalCol = (finalCol * (2.15 * finalCol + 0.03)) / (finalCol * (2.10 * finalCol + 0.58) + 0.06);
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
    // PROCEDURAL ROSE-QUARTZ & CHAMPAGNE-GOLD STARDUST (360 pts)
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

    const dustGeo1 = buildDust(200);
    const dustMat1 = new THREE.PointsMaterial({
      size: 0.52,
      map: sparkTex,
      color: new THREE.Color(0xf9a8d4), // blush rose quartz
      transparent: true,
      opacity: 0.46,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });
    const dust1 = new THREE.Points(dustGeo1, dustMat1);
    scene.add(dust1);

    const dustGeo2 = buildDust(160);
    const dustMat2 = new THREE.PointsMaterial({
      size: 0.6,
      map: sparkTex,
      color: new THREE.Color(0xfcd34d), // champagne gold
      transparent: true,
      opacity: 0.38,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });
    const dust2 = new THREE.Points(dustGeo2, dustMat2);
    scene.add(dust2);

    // =========================================================================
    // INTERACTION (MOUSE, TOUCH, CLICK PULSE), RESIZE & GPU SLEEP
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

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      uniforms.uResolution.value.set(w * renderer.getPixelRatio(), h * renderer.getPixelRatio());
    };

    // Sync initial framebuffer resolution (essential on HiDPI/Retina displays)
    uniforms.uResolution.value.set(
      width * renderer.getPixelRatio(),
      height * renderer.getPixelRatio()
    );

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    window.addEventListener('resize', handleResize);

    const clock = new THREE.Clock();
    let animationFrameId = 0;
    let isHidden = document.hidden;

    const handleVisibilityChange = () => {
      isHidden = document.hidden;
      if (!isHidden) {
        clock.getDelta();
        cancelAnimationFrame(animationFrameId);
        animationFrameId = requestAnimationFrame(animate);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const animate = () => {
      if (isHidden) return;
      animationFrameId = requestAnimationFrame(animate);

      const d = Math.min(clock.getDelta(), 0.1);
      uniforms.uTime.value += d;

      // Decay click shockwave smoothly
      if (uniforms.uClickWave.value > 0.001) {
        uniforms.uClickWave.value = Math.max(0.0, uniforms.uClickWave.value - d * 1.15);
      }

      uniforms.uMouse.value.x += (mouseTarget.x - uniforms.uMouse.value.x) * 0.05;
      uniforms.uMouse.value.y += (mouseTarget.y - uniforms.uMouse.value.y) * 0.05;

      // Smooth morph: 1.0 = sculpted Hero Gyroid Orb, 0.0 = shattered cosmic ribbons
      const targetMorph = isHeroRef.current ? 1.0 : 0.0;
      uniforms.uMorph.value += (targetMorph - uniforms.uMorph.value) * 0.048;

      const t = uniforms.uTime.value;
      dust1.rotation.z = -0.026 * t;
      dust1.rotation.y = 0.015 * t;
      dust2.rotation.z = 0.022 * t;
      dust2.rotation.x = -0.013 * t;

      // Expand stardust outward as the orb shatters into space on inner pages
      const dustScale = 1.0 + (1.0 - uniforms.uMorph.value) * 0.42;
      dust1.scale.setScalar(dustScale);
      dust2.scale.setScalar(dustScale);

      camera.position.x += (-mouseTarget.x * 0.008 - camera.position.x) * 0.05;
      camera.position.y += (mouseTarget.y * 0.008 - camera.position.y) * 0.05;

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
      <div
        className={`absolute inset-0 pointer-events-none transition-opacity duration-700 ease-out ${
          isHero ? 'opacity-0 bg-transparent' : 'opacity-50 bg-[#050408]/50'
        }`}
      />
    </div>
  );
};

export default LITOrbCanvas;
