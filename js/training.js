import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

// Separate training scene. It only clones the editor's already-customised avatar;
// the editor Stage, GLB files, outfit data and original renderer are never changed.
export function openTraining(stage, onExit) {
  if (!stage?.character || !stage?.gltf) throw new Error('Load a character before entering training.');
  stage.renderer.setAnimationLoop(null); // pause the preview while the separate game view is active
  const root = document.createElement('section');
  root.id = 'training-mode';
  root.innerHTML = `
    <canvas id="training-canvas" aria-label="Third-person training terrain"></canvas>
    <div class="training-top"><button id="training-back">← العودة للتخصيص</button><span>ساحة التدريب</span></div>
    <div class="training-stick" id="training-stick"><div class="training-stick-knob" id="training-knob"></div></div>
    <div class="training-actions">
      <button id="training-run">ركض</button>
    </div>`;
  document.body.append(root);
  const canvas = root.querySelector('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9db8c2);
  scene.fog = new THREE.Fog(0x9db8c2, 28, 78);

  const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 140);
  const hemi = new THREE.HemisphereLight(0xe5f1ff, 0x5c6548, 1.5);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffedcf, 2.3);
  sun.position.set(-18, 28, 12);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = sun.shadow.camera.bottom = -28;
  sun.shadow.camera.right = sun.shadow.camera.top = 28;
  sun.shadow.bias = -0.00025;
  scene.add(sun);

  const heightAt = (x, z) => {
    const edge = Math.max(0, 1 - Math.pow(Math.hypot(x, z) / 39, 4));
    const hills = Math.sin(x * 0.105 + 0.6) * 1.45 + Math.cos(z * 0.12) * 1.05
      + Math.sin((x + z) * 0.19) * 0.42 + Math.cos((x - z) * 0.075) * 0.8;
    const mound = 2.2 * Math.exp(-((x - 13) ** 2 + (z + 8) ** 2) / 150)
      + 1.5 * Math.exp(-((x + 15) ** 2 + (z - 12) ** 2) / 110);
    return Math.max(-0.2, (hills + mound) * edge - 0.25);
  };
  const segments = 150, size = 82, half = size / 2;
  const geo = new THREE.PlaneGeometry(size, size, segments, segments);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = [];
  const cGrass = new THREE.Color(0x637b45), cDry = new THREE.Color(0x9a875e), cRock = new THREE.Color(0x77766b);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i), y = heightAt(x, z);
    pos.setY(i, y);
    const slope = Math.abs((heightAt(x + .18, z) - heightAt(x - .18, z)) + (heightAt(x, z + .18) - heightAt(x, z - .18)));
    const color = cGrass.clone().lerp(cDry, THREE.MathUtils.clamp((y + 0.2) * .08 + .16, .08, .48));
    if (slope > .28) color.lerp(cRock, Math.min(.55, slope * .32));
    const variation = 0.96 + 0.04 * Math.sin(x * 2.1 + z * 1.7);
    color.multiplyScalar(variation);
    colors.push(color.r, color.g, color.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const ground = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
  ground.receiveShadow = true;
  ground.frustumCulled = false;
  scene.add(ground);

  // A soft sky-lit horizon and natural terrain only; no buildings, vehicles, bots or missions.
  const avatar = cloneSkinned(stage.character);
  avatar.position.set(0, 0, 0);
  // Preserve the character's authored/editor orientation; forcing zero can
  // reverse the apparent forward direction for models corrected in the editor.
  const initialAvatarYaw = avatar.rotation.y;
  avatar.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; } });
  scene.add(avatar);
  const fixedAvatarScale = avatar.scale.clone();
  const box = new THREE.Box3().setFromObject(avatar);
  const footOffset = -box.min.y;
  avatar.position.y = heightAt(0, 0) + footOffset;

  const mixer = new THREE.AnimationMixer(avatar);
  const clips = stage.gltf.animations || [];
  const clipName = c => String(c?.name || '').normalize('NFKD').replace(/[^a-z0-9]/gi, '').toLowerCase();
  const pickClip = (pattern) => clips.find(c => pattern.test(clipName(c)));
  const idleClip = pickClip(/idle|stand|breath|neutral/i) || clips[0];
  // Only accept locomotion clips whose tracks actually bind to leg bones on THIS avatar.
  // A matching clip name or a track string alone is not proof that Three.js can animate this rig.
  const boneNames = new Set();
  avatar.traverse(o => { if (o.isBone) boneNames.add(o.name); });
  const trackBoneName = track => {
    try { return THREE.PropertyBinding.parseTrackName(track.name).nodeName; }
    catch { return String(track.name || '').split('.')[0]; }
  };
  const hasBoundLegTracks = clip => (clip?.tracks || []).some(track => {
    const name = trackBoneName(track);
    const normalized = String(name || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
    const isLeg = /(left|right).*(upleg|thigh|legupper|lowerleg|calf|shin|leglower)|(upleg|thigh|lowerleg|calf|shin).*(left|right)/i.test(normalized);
    return isLeg && boneNames.has(name);
  });
  const isWalkName = clip => /walk|walking|walkcycle|locomotion|moveforward/i.test(clipName(clip));
  const isRunName = clip => /run|jog|sprint|running/i.test(clipName(clip));
  const walkSourceClip = clips.find(c => isWalkName(c) && hasBoundLegTracks(c));
  const runSourceClip = clips.find(c => isRunName(c) && hasBoundLegTracks(c)) || walkSourceClip;

  // The joystick controls the avatar root position. Hips horizontal position
  // tracks must therefore not move the body backward/forward inside that root.
  // Remove horizontal pelvis translation from the cloned locomotion clips while
  // preserving vertical pelvis bounce and every bone rotation. This prevents
  // the first frames of a walk cycle from pulling the character backward before
  // the root movement carries it forward. The source GLB animations stay intact.
  const inPlaceClipCache = new Map();
  const asInPlaceLocomotion = (sourceClip, loopStart = 0, loopEnd = null) => {
    if (!sourceClip) return null;
    if (inPlaceClipCache.has(sourceClip)) return inPlaceClipCache.get(sourceClip);
    const clip = sourceClip.clone();
    // Make locomotion loop only over the authored gait section. MakeHuman's
    // moves.json defines Walk as start=0.5 with loop=[1.0, 2.6]; the lead-in
    // between those points contains an anticipatory backward weight shift.
    // Trimming that lead-in prevents the character from stepping backward
    // when the joystick is first pushed, without changing the source GLB.
    const end = Math.min(loopEnd ?? clip.duration, clip.duration);
    const start = Math.min(loopStart, Math.max(0, end - 0.05));
    if (end > start + 0.05) {
      for (const track of clip.tracks) {
        // KeyframeTrack.trim() already shifts the retained timestamps by -start.
        // Shifting a second time starts the gait at the wrong phase and can replay
        // the backward anticipation pose on the first locomotion frames.
        track.trim(start, end);
      }
      clip.resetDuration();
    }
    for (const track of clip.tracks) {
      const name = String(track.name || '').toLowerCase();
      if (!name.includes('hips') || !name.endsWith('.position')) continue;
      const size = track.getValueSize();
      if (size !== 3 || track.times.length < 2) continue;
      const values = track.values;
      const baseX = values[0];
      const baseZ = values[2];
      for (let i = 0; i < track.times.length; i++) {
        values[i * size] = baseX;
        values[i * size + 2] = baseZ;
      }
      track.needsUpdate = true;
    }
    inPlaceClipCache.set(sourceClip, clip);
    return clip;
  };
  // Keep the complete original walk clip and all authored keys/timestamps.
  // Playback below loops only the stable gait interval so its anticipatory
  // backward weight-shift is not replayed when movement begins.
  const walkClip = asInPlaceLocomotion(walkSourceClip);
  const runClip = runSourceClip === walkSourceClip
    ? walkClip
    : asInPlaceLocomotion(runSourceClip);
  let currentAction = null;
  const play = (clip, startAt = 0) => {
    if (!clip) return;
    const next = mixer.clipAction(clip);

    // Movement calls play() every render frame. Never reset the same action
    // from that hot path; only reset when switching to a different clip.
    if (currentAction === next) return;

    next.enabled = true;
    next.paused = false;
    next.clampWhenFinished = false;
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.reset();
    // Preserve the original Walk animation's authored start position.
    next.time = THREE.MathUtils.clamp(startAt, 0, Math.max(0, clip.duration - 0.05));
    next.setEffectiveTimeScale(1);
    next.setEffectiveWeight(1);
    next.play();
    next.fadeIn(.22);
    if (currentAction) currentAction.fadeOut(.22);
    currentAction = next;
  };
  play(idleClip);

  let moveX = 0, moveZ = 0, sprint = false;
  // Hysteresis prevents tiny joystick fluctuations around the dead-zone from
  // repeatedly switching idle/walk and restarting the walk cycle.
  let moving = false;
  let wasMoving = false;
  // Joystick forward is locked to the current third-person camera heading
  // at the start of each input. The camera is behind the avatar, so pushing
  // up always moves away from the camera; animation never drives root motion.
  let movementBaseYaw = initialAvatarYaw;
  let lastMoveInputAt = 0;
  // Original rigid third-person camera: fixed behind the avatar.
  let last = performance.now(), lastDraw = 0, raf = 0, alive = true;
  const direction = new THREE.Vector3();
  // Horizontal 360-degree camera orbit, controlled by dragging on the game view.
  let cameraOrbitYaw = initialAvatarYaw;
  // The camera is rigidly mounted to the avatar heading. No yaw lag.
  // User orbit is applied as a local offset around the same fixed mount.
  let cameraDragPointer = null;
  let cameraLastPointerX = 0;
  // Some imported GLB clips animate the Armature/scene-node scale rather than
  // only bones. Preserve every non-bone node transform around mixer.update()
  // so an animation cannot make the avatar appear to zoom in/out.
  const stableAvatarNodes = [];
  avatar.traverse(node => { if (!node.isBone) stableAvatarNodes.push(node); });
  const stableNodeTransforms = stableAvatarNodes.map(node => ({
    node, position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3()
  }));
  // Keep the imported rig's bone dimensions fixed. Some GLB locomotion clips
  // contain bone-scale tracks; allowing those tracks to play can make the
  // whole character visibly grow/shrink while the camera distance stays fixed.
  const stableBoneScales = [];
  avatar.traverse(node => {
    if (node.isBone) stableBoneScales.push({ node, scale: node.scale.clone() });
  });
  const resize = () => {
    const w = root.clientWidth, h = root.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(root);
  resize();

  // Drag anywhere on the 3D view to orbit the camera around the avatar.
  // The joystick and action buttons remain independent controls.
  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cameraDragPointer = e.pointerId;
    cameraLastPointerX = e.clientX;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', e => {
    if (e.pointerId !== cameraDragPointer) return;
    const deltaX = e.clientX - cameraLastPointerX;
    cameraLastPointerX = e.clientX;
    cameraOrbitYaw -= deltaX * 0.008 * settings.sensitivity;
  });
  const releaseCameraDrag = e => {
    if (e.pointerId === cameraDragPointer) cameraDragPointer = null;
  };
  canvas.addEventListener('pointerup', releaseCameraDrag);
  canvas.addEventListener('pointercancel', releaseCameraDrag);

  const stick = root.querySelector('#training-stick');
  const knob = root.querySelector('#training-knob');
  let stickPointer = null, stickEngaged = false, heldMoveX = 0, heldMoveZ = 0;
  let stickOriginX = 0, stickOriginY = 0;
  const setStick = (e) => {
    // The finger-down point becomes a neutral joystick origin. Do not interpret
    // the location where the user first touches the joystick as a movement
    // command; otherwise touching its lower half can instantly walk backward.
    const dx = e.clientX - stickOriginX, dy = e.clientY - stickOriginY;
    const len = Math.hypot(dx, dy);
    const scale = len > 43 ? 43 / len : 1;
    moveX = dx / 43 * scale;
    moveZ = -dy / 43 * scale;
    if (Math.hypot(moveX, moveZ) > .10) {
      heldMoveX = moveX;
      heldMoveZ = moveZ;
    } else {
      heldMoveX = 0;
      heldMoveZ = 0;
    }
    knob.style.transform = `translate(${dx * scale}px,${dy * scale}px)`;
  };
  stick.addEventListener('pointerdown', e => {
    // Keep joystick pointer capture independent from the camera drag handler.
    e.stopPropagation();
    stickPointer = e.pointerId;
    stickEngaged = true;
    stickOriginX = e.clientX;
    stickOriginY = e.clientY;
    moveX = moveZ = heldMoveX = heldMoveZ = 0;
    knob.style.transform = 'translate(0,0)';
    stick.setPointerCapture(e.pointerId);
  });
  stick.addEventListener('pointermove', e => {
    if (e.pointerId !== stickPointer) return;
    e.stopPropagation();
    setStick(e);
  });
  const releaseStick = e => { if (e.pointerId !== stickPointer) return; stickPointer = null; stickEngaged = false; heldMoveX = heldMoveZ = 0; moveX = moveZ = 0; knob.style.transform = 'translate(0,0)'; };
  stick.addEventListener('pointerup', releaseStick);
  stick.addEventListener('pointercancel', releaseStick);
  root.querySelector('#training-run').addEventListener('pointerdown', () => { sprint = true; });
  const stopRun = () => { sprint = false; };
  root.querySelector('#training-run').addEventListener('pointerup', stopRun);
  root.querySelector('#training-run').addEventListener('pointercancel', stopRun);
  root.querySelector('#training-run').addEventListener('pointerleave', stopRun);
  // Procedural Mixamo-compatible fallback, used only when no real bound walk clip exists.
  const findBone = (side, part) => {
    const patterns = {
      upperLeg: side === 'left' ? /mixamorigleftupleg|leftupleg|leftthigh|leftlegupper/i : /mixamorigrightupleg|rightupleg|rightthigh|rightlegupper/i,
      lowerLeg: side === 'left' ? /mixamorigleftleg|leftlowerleg|leftcalf|leftshin/i : /mixamorigrightleg|rightlowerleg|rightcalf|rightshin/i,
      upperArm: side === 'left' ? /mixamorigleftarm|leftupperarm|leftarm$/i : /mixamorigrightarm|rightupperarm|rightarm$/i,
      lowerArm: side === 'left' ? /mixamorigleftforearm|leftforearm|leftlowerarm/i : /mixamorigrightforearm|rightforearm|rightlowerarm/i,
      foot: side === 'left' ? /mixamorigleftfoot|leftfoot|leftankle/i : /mixamorigrightfoot|rightfoot|rightankle/i,
      hips: /mixamorighips|hips|pelvis/i,
      spine: /mixamorigspine$|^spine$/i,
      chest: /mixamorigspine1|mixamorigchest|^chest$/i,
    };
    let found = null;
    avatar.traverse(o => {
      if (!o.isBone || found) return;
      const n = String(o.name || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
      if (patterns[part]?.test(n)) found = o;
    });
    return found;
  };
  const gait = {
    leftLeg: findBone('left','upperLeg'), rightLeg: findBone('right','upperLeg'),
    leftArm: findBone('left','upperArm'), rightArm: findBone('right','upperArm'),
    leftKnee: findBone('left','lowerLeg'), rightKnee: findBone('right','lowerLeg'),
    leftForearm: findBone('left','lowerArm'), rightForearm: findBone('right','lowerArm'),
    leftFoot: findBone('left','foot'), rightFoot: findBone('right','foot'),
    hips: findBone('','hips'),
    spine: findBone('','spine'),
    chest: findBone('','chest'),
  };
  const restPose = new Map(Object.values(gait).filter(Boolean).map(b => [b, b.quaternion.clone()]));
  const restorePose = () => restPose.forEach((q,b) => b.quaternion.copy(q));
  const gaitAxis = new THREE.Vector3(1,0,0);
  const gaitQuat = new THREE.Quaternion();
  let proceduralGait = false, activeEmote = null, gaitPhase = 0;
  // Training stays minimal: map, third-person orbit, movement joystick and run button.
  const settings = { sensitivity: 1, walk: 2.8, run: 6, fps: 60 };
  // Free Fire-inspired third-person framing: slightly wider view, moderate
  // fixed follow distance, and a lower torso-level target for a full character view.
  const CAMERA_FOLLOW_DISTANCE = 2.0;
  const CAMERA_TARGET_HEIGHT = 1.05;
  const CAMERA_PITCH = .14;
  // Keep the camera as a scene-level camera. Rebuild its fixed world-space
  // offset from the avatar heading each frame; this avoids changing the
  // character's scene graph or GLB rig while keeping a rigid third-person view.
  const cameraTarget = new THREE.Vector3();
  const cameraOffset = new THREE.Vector3();
  camera.position.set(0, CAMERA_TARGET_HEIGHT + Math.sin(CAMERA_PITCH) * CAMERA_FOLLOW_DISTANCE,
    -Math.cos(CAMERA_PITCH) * CAMERA_FOLLOW_DISTANCE);
  const exit = () => {
    if (!alive) return;
    alive = false;
    cancelAnimationFrame(raf);
    observer.disconnect();
    window.removeEventListener('keydown', keyDown); window.removeEventListener('keyup', keyUp);
    renderer.setAnimationLoop(null);
    renderer.dispose();
    stage.renderer.setAnimationLoop(() => stage.frame());
    geo.dispose();
    ground.material.dispose();
    root.remove();
    onExit?.();
  };
  root.querySelector('#training-back').addEventListener('click', exit);
  const keyDown = e => {
    if (e.key === 'Escape') exit();
    if (e.key === 'Shift') sprint = true;
    if (e.key === 'w' || e.key === 'ArrowUp') moveZ = 1;
    if (e.key === 's' || e.key === 'ArrowDown') moveZ = -1;
    if (e.key === 'a' || e.key === 'ArrowLeft') moveX = -1;
    if (e.key === 'd' || e.key === 'ArrowRight') moveX = 1;
  };
  const keyUp = e => {
    if (e.key === 'Shift') sprint = false;
    if (['w','s','ArrowUp','ArrowDown'].includes(e.key)) moveZ = 0;
    if (['a','d','ArrowLeft','ArrowRight'].includes(e.key)) moveX = 0;
  };
  window.addEventListener('keydown', keyDown);
  window.addEventListener('keyup', keyUp);

  const frame = now => {
    if (!alive) return;
    const dt = Math.min((now - last) / 1000, .04); last = now;
    // While the joystick is physically held, locomotion stays active.
    // Use its last deliberate direction through touch dead-zones/jitter;
    // only pointer release is allowed to transition the avatar to idle.
    const inputX = stickEngaged ? heldMoveX : moveX;
    const inputZ = stickEngaged ? heldMoveZ : moveZ;
    const inputLen = Math.hypot(inputX, inputZ);
    // Touching the stick is not movement by itself. A pointer-down at its
    // centre produces a zero vector; treating that as locomotion makes
    // atan2(0, 0) reset the avatar heading and swings the camera on contact.
    // Start movement only after a deliberate direction leaves the dead zone.
    moving = inputLen > .10;
    if (moving && !wasMoving) movementBaseYaw = cameraOrbitYaw;
    if (moving) lastMoveInputAt = now;
    wasMoving = moving;
    if (moving && activeEmote) activeEmote = null;

    if (moving) {
      // Keep the avatar moving for as long as the joystick remains outside
      // the dead zone. Animation selection is stable and never resets per frame.
      const speed = sprint ? settings.run : settings.walk;
      // Use the avatar's facing direction as the movement basis.
      // The camera can orbit independently without reversing forward travel.
      const moveYaw = movementBaseYaw;
      const forward = new THREE.Vector3(Math.sin(moveYaw), 0, Math.cos(moveYaw));
      const right = new THREE.Vector3(Math.cos(moveYaw), 0, -Math.sin(moveYaw));
      direction.copy(forward).multiplyScalar(inputZ).addScaledVector(right, inputX);
      const directionLengthSq = direction.lengthSq();
      if (directionLengthSq > 1e-8) {
        direction.normalize();
        avatar.position.x += direction.x * speed * Math.min(1, inputLen) * dt;
        avatar.position.z += direction.z * speed * Math.min(1, inputLen) * dt;
        // Face the actual travel vector only when a valid direction exists.
        // Never feed a zero joystick vector to atan2(0, 0).
        avatar.rotation.y = Math.atan2(direction.x, direction.z);
      }
      const locomotion = sprint ? runClip : walkClip;
      if (locomotion) {
        proceduralGait = false;
        play(locomotion, locomotion === walkClip ? 1.0 : 0.5);
      } else {
        if (!proceduralGait) {
          mixer.stopAllAction();
          currentAction = null;
          restorePose();
          gaitPhase = 0;
        }
        proceduralGait = true;
      }
    } else if (!activeEmote) {
      // Stop locomotion only after the joystick is released.
      proceduralGait = false;
      restorePose();
      play(idleClip);
    }
    // Advance the selected clip first; apply the fallback gait afterwards so the mixer
    // cannot overwrite the procedural leg/arm swing in the same frame.
    // The animation mixer may contain root-level position/rotation/scale tracks.
    // Those tracks must never take ownership of the gameplay root: they can
    // overwrite joystick movement, rotate the player under the camera, or
    // change the apparent character size on every animation loop. Preserve the
    // editor-customized root transform around the mixer update; skeletal tracks
    // continue animating normally, and terrain height is recalculated below.
    for (const saved of stableNodeTransforms) {
      saved.position.copy(saved.node.position);
      saved.quaternion.copy(saved.node.quaternion);
      saved.scale.copy(saved.node.scale);
    }
    mixer.update(dt);
    // Keep the full source walk animation intact, but manually wrap playback
    // from the authored gait start (1.0s) to its loop end (2.6s). This avoids
    // replaying the anticipatory backward step while preserving every source
    // keyframe and its original timestamp in the cloned clip.
    if (currentAction && currentAction.getClip() === walkClip) {
      const gaitLoopEnd = Math.min(2.6, walkClip.duration);
      if (currentAction.time >= gaitLoopEnd) currentAction.time = Math.min(1.0, gaitLoopEnd - 0.05);
    }
    for (const saved of stableNodeTransforms) {
      saved.node.position.copy(saved.position);
      saved.node.quaternion.copy(saved.quaternion);
      saved.node.scale.copy(saved.scale);
    }
    for (const saved of stableBoneScales) saved.node.scale.copy(saved.scale);
    // Movement and animation are never allowed to scale the character root.
    avatar.scale.copy(fixedAvatarScale);
    if (proceduralGait) {
      const running = sprint;
      gaitPhase += dt * (running ? 13.2 : 8.2) * Math.max(.35, inputLen);
      const phase = gaitPhase;
      const swing = Math.sin(phase);
      const opposite = Math.sin(phase + Math.PI);
      const stride = swing * (running ? .82 : .46);
      const kneeL = Math.max(0, opposite) * (running ? 1.05 : .50);
      const kneeR = Math.max(0, swing) * (running ? 1.05 : .50);
      const setSwing = (bone, angle) => {
        if (!bone) return;
        gaitQuat.setFromAxisAngle(gaitAxis, angle);
        bone.quaternion.copy(restPose.get(bone)).multiply(gaitQuat);
      };
      // Opposing arm/leg movement, stronger knee lift and bent elbows for a sprint.
      setSwing(gait.leftLeg, stride);
      setSwing(gait.rightLeg, -stride);
      setSwing(gait.leftKnee, kneeL);
      setSwing(gait.rightKnee, kneeR);
      setSwing(gait.leftArm, -stride * (running ? .72 : .62) - (running ? .12 : 0));
      setSwing(gait.rightArm, stride * (running ? .72 : .62) - (running ? .12 : 0));
      setSwing(gait.leftForearm, running ? .62 + Math.max(0, swing) * .18 : .12);
      setSwing(gait.rightForearm, running ? .62 + Math.max(0, opposite) * .18 : .12);
      setSwing(gait.leftFoot, -Math.max(0, swing) * (running ? .28 : .12));
      setSwing(gait.rightFoot, -Math.max(0, opposite) * (running ? .28 : .12));
      // Subtle torso lean, pelvis counter-rotation and vertical running bounce.
      setSwing(gait.hips, Math.sin(phase * 2) * (running ? .055 : .035) - (running ? .10 : .015));
      setSwing(gait.spine, running ? .10 : .015);
      setSwing(gait.chest, running ? .055 : .01);
      // Root bounce is applied after terrain height is calculated.
    }
    const radial = Math.hypot(avatar.position.x, avatar.position.z);
    if (radial > 36) { avatar.position.x *= 36 / radial; avatar.position.z *= 36 / radial; }
    const floor = heightAt(avatar.position.x, avatar.position.z) + footOffset;
    const bodyBounce = proceduralGait ? Math.abs(Math.sin(gaitPhase * 2)) * (sprint ? .055 : .025) : 0;
    avatar.position.y = floor + bodyBounce;

    // Fixed-distance third-person follow: position is calculated from the
    // avatar's current heading plus the user's 360-degree orbit offset.
    // Camera remains outside the avatar hierarchy so the GLB stays untouched.
    const followYaw = cameraOrbitYaw;
    cameraTarget.set(avatar.position.x, floor + CAMERA_TARGET_HEIGHT, avatar.position.z);
    cameraOffset.set(
      -Math.sin(followYaw) * Math.cos(CAMERA_PITCH) * CAMERA_FOLLOW_DISTANCE,
      Math.sin(CAMERA_PITCH) * CAMERA_FOLLOW_DISTANCE,
      -Math.cos(followYaw) * Math.cos(CAMERA_PITCH) * CAMERA_FOLLOW_DISTANCE
    );
    // Enforce one exact camera-to-target distance for idle, walk and sprint.
    cameraOffset.setLength(CAMERA_FOLLOW_DISTANCE);
    camera.position.copy(cameraTarget).add(cameraOffset);
    camera.fov = 65;
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    camera.lookAt(cameraTarget);
    if (now - lastDraw >= 1000 / settings.fps) { renderer.render(scene, camera); lastDraw = now; }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return exit;
}
