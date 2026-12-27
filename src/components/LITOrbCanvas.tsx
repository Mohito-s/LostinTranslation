import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';

interface LITOrbCanvasProps {
  className?: string;
  interactive?: boolean;
  isHero?: boolean;
}

/**
 * Generates a soft radial glow texture procedurally on an offscreen 2D canvas.
 * Zero external image assets required.
 */
function createProceduralGlowTexture(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0.0, 'rgba(255, 250, 245, 1.0)');
    grad.addColorStop(0.28, 'rgba(255, 224, 232, 0.72)');
    grad.addColorStop(0.62, 'rgba(246, 200, 128, 0.22)');
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Original 100% procedural Three.js WebGL background for LostInTranslation:
 * obsidian-black core with soft rose-quartz & champagne-gold Fresnel silk veins,
 * subtle dual orbital rings, and procedural stardust particles.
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
        antialias: true,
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
    renderer.setClearColor(0x060509, 1);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(48, aspect, 0.5, 400);

    const computeLayout = (asp: number) => {
      const isPortrait = asp < 0.85;
      if (!isPortrait) {
        return { camZ: 44, orbY: 0, orbScale: 1.0, bgOffsetY: 0.0 };
      }
      // On narrow mobile screens, showcase the orb + rings cleanly in the upper hero window
      // so the sphere is the unobstructed centerpiece above the title and CTA buttons.
      const clampedAsp = Math.max(asp, 0.42);
      const camZ = Math.min(72, Math.max(52, 31 / clampedAsp));
      return { camZ, orbY: 8.6, orbScale: 0.96, bgOffsetY: 0.22 };
    };

    const initialLayout = computeLayout(aspect);
    camera.position.set(0, 0, initialLayout.camZ);

    // --------------------------------------------------------
    // 1. Subtle Obsidian + Rose-Gold Ambient Backdrop Shader
    // --------------------------------------------------------
    const bgUniforms = {
      uTime: { value: 0 },
      uIntensity: { value: isHero ? 1.0 : 0.3 },
      uMouse: { value: new THREE.Vector2(0, 0) },
      uAspect: { value: aspect },
      uCenterOffsetY: { value: initialLayout.bgOffsetY },
    };

    const bgMaterial = new THREE.ShaderMaterial({
      uniforms: bgUniforms,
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
        varying vec2 vUv;
        uniform float uTime;
        uniform float uIntensity;
        uniform vec2 uMouse;
        uniform float uAspect;
        uniform float uCenterOffsetY;

        void main() {
          vec2 p = (vUv - vec2(0.5, 0.5 + uCenterOffsetY)) * vec2(uAspect, 1.0);
          p -= uMouse * 0.04;

          float dist = length(p);
          float angle = atan(p.y, p.x);

          // Velvety obsidian base
          vec3 obsidian = vec3(0.024, 0.018, 0.032);
          vec3 softRose = vec3(0.92, 0.56, 0.72);
          vec3 warmGold = vec3(0.95, 0.76, 0.42);

          // Slow drifting radial silk aura behind the orb
          float wave = 0.5 + 0.5 * sin(angle * 2.0 + uTime * 0.35 + dist * 3.0);
          float glow = exp(-dist * dist * 3.4) * 0.24 * uIntensity;
          float outerMist = exp(-dist * dist * 1.15) * 0.08 * uIntensity;

          vec3 auraCol = mix(softRose, warmGold, wave);
          vec3 col = obsidian + auraCol * glow + softRose * outerMist * 0.55;

          // Subtle vignette for crisp typography contrast
          float vignette = smoothstep(1.35, 0.25, dist);
          col *= mix(0.65, 1.0, vignette);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    const bgMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMaterial);
    bgMesh.frustumCulled = false;
    bgMesh.renderOrder = -10;
    scene.add(bgMesh);

    // --------------------------------------------------------
    // 2. Central Living Obsidian / Rose-Quartz / Gold 3D Orb
    // --------------------------------------------------------
    const orbGroup = new THREE.Group();
    orbGroup.position.y = initialLayout.orbY;
    orbGroup.scale.setScalar(initialLayout.orbScale);
    scene.add(orbGroup);

    const orbUniforms = {
      uTime: { value: 0 },
      uOpacity: { value: isHero ? 1.0 : 0.32 },
    };

    const orbGeo = new THREE.IcosahedronGeometry(11.2, 64);
    const orbMaterial = new THREE.ShaderMaterial({
      uniforms: orbUniforms,
      transparent: true,
      vertexShader: `
        uniform float uTime;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying vec3 vPos;
        varying float vWave;

        float organicField(vec3 p, float t) {
          float n1 = sin(p.x * 0.32 + t * 0.75) * cos(p.y * 0.28 - t * 0.55) * sin(p.z * 0.30 + t * 0.65);
          float n2 = cos(p.x * 0.65 - p.z * 0.52 + t * 0.9) * sin(p.y * 0.58 + t * 0.45);
          return n1 * 0.65 + n2 * 0.35;
        }

        void main() {
          float disp = organicField(position, uTime);
          vWave = disp;
          vec3 displaced = position + normal * (disp * 0.85);
          vPos = displaced;

          vec4 mvPosition = modelViewMatrix * vec4(displaced, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPosition.xyz);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uOpacity;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying vec3 vPos;
        varying float vWave;

        void main() {
          vec3 N = normalize(vNormal);
          vec3 V = normalize(vViewDir);
          float ndotv = clamp(dot(N, V), 0.0, 1.0);
          float fresnel = pow(1.0 - ndotv, 2.35);

          // Palette: obsidian black core + blush rose quartz + champagne gold
          vec3 coreBlack = vec3(0.035, 0.025, 0.048);
          vec3 roseQuartz = vec3(0.96, 0.62, 0.76);
          vec3 blushSilk = vec3(0.98, 0.76, 0.84);
          vec3 champagneGold = vec3(0.97, 0.79, 0.46);

          // Flowing silk veins across the surface
          float ribbon = sin(vPos.y * 0.42 + vPos.x * 0.28 + uTime * 0.65 + vWave * 2.4);
          float veinMask = smoothstep(0.25, 0.95, ribbon * 0.5 + 0.5);
          float goldRidge = pow(smoothstep(0.55, 1.0, sin(vPos.x * 0.38 - vPos.z * 0.35 - uTime * 0.5) * 0.5 + 0.5), 2.2);

          // Directional soft key highlights (rose top-left, gold bottom-right)
          vec3 keyLight1 = normalize(vec3(-0.7, 0.65, 0.55));
          vec3 keyLight2 = normalize(vec3(0.75, -0.45, 0.5));
          float diff1 = max(dot(N, keyLight1), 0.0);
          float diff2 = max(dot(N, keyLight2), 0.0);

          vec3 col = coreBlack;
          col = mix(col, roseQuartz * 0.38, veinMask * 0.45);
          col += roseQuartz * pow(diff1, 3.0) * 0.36;
          col += champagneGold * pow(diff2, 2.6) * 0.42;
          col += champagneGold * goldRidge * 0.26;

          // Luminous rose-gold Fresnel rim
          vec3 rimCol = mix(blushSilk, champagneGold, 0.45 + 0.45 * sin(vPos.x * 0.2 + uTime * 0.4));
          col += rimCol * fresnel * 1.15;

          // Keep center velvety and readable behind foreground text
          col = clamp(col, 0.0, 0.96);
          gl_FragColor = vec4(col, uOpacity * 0.92);
        }
      `,
    });

    const orbMesh = new THREE.Mesh(orbGeo, orbMaterial);
    orbGroup.add(orbMesh);

    // Soft BackSide atmospheric halo
    const haloGeo = new THREE.SphereGeometry(13.2, 48, 48);
    const haloMaterial = new THREE.ShaderMaterial({
      uniforms: orbUniforms,
      transparent: true,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPosition.xyz);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uOpacity;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          float rim = pow(clamp(0.65 - dot(normalize(vNormal), normalize(vViewDir)), 0.0, 1.0), 3.0);
          vec3 rose = vec3(0.95, 0.58, 0.74);
          vec3 gold = vec3(0.98, 0.80, 0.48);
          vec3 haloCol = mix(rose, gold, 0.5 + 0.5 * sin(uTime * 0.35));
          gl_FragColor = vec4(haloCol * rim * 0.65, rim * uOpacity * 0.55);
        }
      `,
    });
    const haloMesh = new THREE.Mesh(haloGeo, haloMaterial);
    orbGroup.add(haloMesh);

    // --------------------------------------------------------
    // 3. Delicate Dual Orbital Rings (Rose Quartz + Gold)
    // --------------------------------------------------------
    const ringGeo1 = new THREE.TorusGeometry(15.2, 0.045, 12, 160);
    const ringMat1 = new THREE.MeshBasicMaterial({
      color: 0xf4a7c1,
      transparent: true,
      opacity: 0.24,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ring1 = new THREE.Mesh(ringGeo1, ringMat1);
    ring1.rotation.set(Math.PI * 0.36, Math.PI * 0.14, 0);
    orbGroup.add(ring1);

    const ringGeo2 = new THREE.TorusGeometry(17.4, 0.035, 12, 160);
    const ringMat2 = new THREE.MeshBasicMaterial({
      color: 0xf6c96e,
      transparent: true,
      opacity: 0.20,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ring2 = new THREE.Mesh(ringGeo2, ringMat2);
    ring2.rotation.set(-Math.PI * 0.28, Math.PI * 0.32, Math.PI * 0.12);
    orbGroup.add(ring2);

    // --------------------------------------------------------
    // 4. Procedural Rose & Gold Stardust Particles (Zero PNGs)
    // --------------------------------------------------------
    const glowTex = createProceduralGlowTexture();
    const buildStarLayer = (count: number, radiusMin: number, radiusMax: number) => {
      const geo = new THREE.BufferGeometry();
      const verts: number[] = [];
      for (let i = 0; i < count; i++) {
        const r = radiusMin + Math.random() * (radiusMax - radiusMin);
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        verts.push(
          r * Math.sin(phi) * Math.cos(theta),
          r * Math.sin(phi) * Math.sin(theta),
          r * Math.cos(phi)
        );
      }
      geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      return geo;
    };

    const starGeoRose = buildStarLayer(180, 16, 46);
    const starMatRose = new THREE.PointsMaterial({
      size: 0.55,
      map: glowTex,
      color: 0xf9a8d4,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });
    const starsRose = new THREE.Points(starGeoRose, starMatRose);
    scene.add(starsRose);

    const starGeoGold = buildStarLayer(140, 18, 52);
    const starMatGold = new THREE.PointsMaterial({
      size: 0.62,
      map: glowTex,
      color: 0xfcd34d,
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });
    const starsGold = new THREE.Points(starGeoGold, starMatGold);
    scene.add(starsGold);

    // --------------------------------------------------------
    // Interaction, Resize & GPU Sleep on Hidden Tabs
    // --------------------------------------------------------
    const mouseTarget = { x: 0, y: 0 };
    const mouseSmooth = { x: 0, y: 0 };

    const handleMouseMove = (e: MouseEvent) => {
      if (!interactive) return;
      mouseTarget.x = (e.clientX / window.innerWidth) * 2 - 1;
      mouseTarget.y = -((e.clientY / window.innerHeight) * 2 - 1);
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!interactive || !e.touches[0]) return;
      mouseTarget.x = (e.touches[0].clientX / window.innerWidth) * 2 - 1;
      mouseTarget.y = -((e.touches[0].clientY / window.innerHeight) * 2 - 1);
    };

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const asp = w / h;
      const layout = computeLayout(asp);
      camera.aspect = asp;
      camera.position.z = layout.camZ;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      orbGroup.position.y = layout.orbY;
      orbGroup.scale.setScalar(layout.orbScale);
      bgUniforms.uAspect.value = asp;
      bgUniforms.uCenterOffsetY.value = layout.bgOffsetY;
    };

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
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
      orbUniforms.uTime.value += d;
      bgUniforms.uTime.value += d;

      mouseSmooth.x += (mouseTarget.x - mouseSmooth.x) * 0.05;
      mouseSmooth.y += (mouseTarget.y - mouseSmooth.y) * 0.05;
      bgUniforms.uMouse.value.set(mouseSmooth.x, mouseSmooth.y);

      const targetOp = isHeroRef.current ? 1.0 : 0.28;
      orbUniforms.uOpacity.value += (targetOp - orbUniforms.uOpacity.value) * 0.06;
      bgUniforms.uIntensity.value += (targetOp - bgUniforms.uIntensity.value) * 0.06;
      ringMat1.opacity = 0.24 * orbUniforms.uOpacity.value;
      ringMat2.opacity = 0.20 * orbUniforms.uOpacity.value;

      const t = orbUniforms.uTime.value;
      orbMesh.rotation.y = t * 0.14 + mouseSmooth.x * 0.35;
      orbMesh.rotation.x = t * 0.08 - mouseSmooth.y * 0.25;

      ring1.rotation.z = t * 0.11;
      ring2.rotation.z = -t * 0.08;

      starsRose.rotation.y = t * 0.025;
      starsRose.rotation.z = -t * 0.015;
      starsGold.rotation.y = -t * 0.02;
      starsGold.rotation.x = t * 0.012;

      camera.position.x += (mouseSmooth.x * 2.2 - camera.position.x) * 0.04;
      camera.position.y += (mouseSmooth.y * 1.6 - camera.position.y) * 0.04;
      camera.lookAt(0, orbGroup.position.y * 0.35, 0);

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(animationFrameId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('resize', handleResize);

      bgMesh.geometry.dispose();
      bgMaterial.dispose();
      orbGeo.dispose();
      orbMaterial.dispose();
      haloGeo.dispose();
      haloMaterial.dispose();
      ringGeo1.dispose();
      ringMat1.dispose();
      ringGeo2.dispose();
      ringMat2.dispose();
      starGeoRose.dispose();
      starMatRose.dispose();
      starGeoGold.dispose();
      starMatGold.dispose();
      glowTex.dispose();
      renderer.dispose();
    };
  }, [interactive]);

  return (
    <div
      ref={containerRef}
      className={`fixed inset-0 w-screen h-screen pointer-events-none z-0 overflow-hidden ${className}`}
      style={{ background: '#060509' }}
    >
      <canvas ref={canvasRef} className="w-full h-full block" />
      <div
        className={`absolute inset-0 pointer-events-none transition-opacity duration-500 ease-out ${
          isHero ? 'opacity-0 bg-transparent' : 'opacity-75 bg-[#060509]/75'
        }`}
      />
    </div>
  );
};

export default LITOrbCanvas;
