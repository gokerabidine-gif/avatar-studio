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
    <div class="training-help">اسحب الشاشة لتدوير الكاميرا ورؤية وجه الشخصية</div>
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

  const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 140);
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
  avatar.rotation.y = 0;
  avatar.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; } });
  scene.add(avatar);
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

  // Convert locomotion clips with root translation into in-place cycles.
  // The game already moves the avatar root from joystick input. Rocketbox's
  // Walk clip also translates the Hips from the first frame to the last;
  // repeating that track makes the pelvis jump back to its start every loop.
  // Remove only the accumulated horizontal drift, preserving the original
  // per-frame sway and all vertical pelvis motion. Source GLB clips stay intact.
  const inPlaceClipCache = new Map();
  const asInPlaceLocomotion = sourceClip => {
    if (!sourceClip) return null;
    if (inPlaceClipCache.has(sourceClip)) return inPlaceClipCache.get(sourceClip);
    const clip = sourceClip.clone();
    for (const track of clip.tracks) {
      const name = String(track.name || '').toLowerCase();
      if (!name.includes('hips') || !name.endsWith('.position')) continue;
      const size = track.getValueSize();
      if (size !== 3 || track.times.length < 2) continue;
      const values = track.values;
      const last = (track.times.length - 1) * size;
      const driftX = values[last] - values[0];
      const driftZ = values[last + 2] - values[2];
      const duration = track.times[track.times.length - 1] - track.times[0];
      if (!(duration > 0)) continue;
      for (let i = 0; i < track.times.length; i++) {
        const u = (track.times[i] - track.times[0]) / duration;
        values[i * size] -= driftX * u;
        values[i * size + 2] -= driftZ * u;
      }
      track.needsUpdate = true;
    }
    inPlaceClipCache.set(sourceClip, clip);
    return clip;
  };
  const walkClip = asInPlaceLocomotion(walkSourceClip);
  const runClip = asInPlaceLocomotion(runSourceClip);
  let currentAction = null;
  const play = (clip) => {
    if (!clip) return;
    const next = mixer.clipAction(clip);

    // Critical: movement calls play() every render frame. Never inspect
    // isRunning() and reset the same action from that hot path: an action can
    // briefly report not-running during a transition, which restarts its
    // animation clock at frame zero and creates the repeated first-step gait.
    // Keep the current action's clock untouched until the requested clip changes.
    if (currentAction === next) return;

    next.enabled = true;
    next.paused = false;
    next.clampWhenFinished = false;
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.reset();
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
  let lastMoveInputAt = 0;
  // Orbit yaw is independent from avatar facing; camera radius stays fixed.
  let cameraYaw = 0, cameraPointer = null, cameraPrevX = 0;
  // Smoothly follow avatar facing so the camera does not snap when switching idle/walk.
  let cameraFollowYaw = avatar.rotation.y;
  let last = performance.now(), lastDraw = 0, raf = 0, alive = true;
  const CAMERA_PITCH = .08; // flatter upward-facing view to reveal more sky
  const direction = new THREE.Vector3(), desiredCamera = new THREE.Vector3();
  const target = new THREE.Vector3();
  // Some imported GLB clips animate the Armature/scene-node scale rather than
  // only bones. Preserve every non-bone node transform around mixer.update()
  // so an animation cannot make the avatar appear to zoom in/out.
  const stableAvatarNodes = [];
  avatar.traverse(node => { if (!node.isBone) stableAvatarNodes.push(node); });
  const stableNodeTransforms = stableAvatarNodes.map(node => ({
    node, position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3()
  }));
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

  const stick = root.querySelector('#training-stick');
  const knob = root.querySelector('#training-knob');
  let stickPointer = null, stickEngaged = false, heldMoveX = 0, heldMoveZ = 0;
  const setStick = (e) => {
    const r = stick.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const len = Math.max(1, Math.hypot(dx, dy)), scale = Math.min(1, 43 / len);
    moveX = dx / 43 * scale; moveZ = -dy / 43 * scale;
    // Keep the last intentional direction while the thumb remains on the stick.
    // Small touch jitter or briefly recentering the thumb must not interrupt gait.
    if (Math.hypot(moveX, moveZ) > .10) { heldMoveX = moveX; heldMoveZ = moveZ; }
    knob.style.transform = `translate(${dx * scale}px,${dy * scale}px)`;
  };
  stick.addEventListener('pointerdown', e => { stickPointer = e.pointerId; stickEngaged = true; stick.setPointerCapture(e.pointerId); setStick(e); });
  stick.addEventListener('pointermove', e => { if (e.pointerId === stickPointer) setStick(e); });
  const releaseStick = e => { if (e.pointerId !== stickPointer) return; stickPointer = null; stickEngaged = false; heldMoveX = heldMoveZ = 0; moveX = moveZ = 0; knob.style.transform = 'translate(0,0)'; };
  stick.addEventListener('pointerup', releaseStick);
  stick.addEventListener('pointercancel', releaseStick);
  root.querySelector('#training-run').addEventListener('pointerdown', () => { sprint = true; });
  const stopRun = () => { sprint = false; };
  root.querySelector('#training-run').addEventListener('pointerup', stopRun);
  root.querySelector('#training-run').addEventListener('pointercancel', stopRun);
  root.querySelector('#training-run').addEventListener('pointerleave', stopRun);
  // Drag the scene horizontally to orbit the camera through a full 360 degrees.
  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cameraPointer = e.pointerId; cameraPrevX = e.clientX;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', e => {
    if (e.pointerId !== cameraPointer) return;
    const dx = e.clientX - cameraPrevX; cameraPrevX = e.clientX;
    cameraYaw -= dx * .006 * settings.sensitivity;
  });
  const releaseCamera = e => { if (e.pointerId === cameraPointer) cameraPointer = null; };
  canvas.addEventListener('pointerup', releaseCamera);
  canvas.addEventListener('pointercancel', releaseCamera);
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
  const emotePanel = document.createElement('div'); emotePanel.className='training-panel'; emotePanel.hidden=true;
  emotePanel.innerHTML='<div class="training-panel-head"><b>الحركات والرقصات</b><button type="button">✕</button></div><div class="training-emote-list"></div><button type="button" class="training-wide">إيقاف الحركة</button>';
  root.append(emotePanel);
  const emoteList=emotePanel.querySelector('.training-emote-list');
  (clips || []).filter(c=>c!==idleClip && c!==walkSourceClip && c!==runSourceClip).forEach(clip=>{const b=document.createElement('button');b.textContent=clip.name;b.onclick=()=>{activeEmote=clip;proceduralGait=false;restorePose();play(clip);emotePanel.hidden=true;};emoteList.append(b);});
  if(!emoteList.children.length) emoteList.textContent='لا توجد حركات إضافية لهذا النموذج.';
  emotePanel.querySelector('.training-panel-head button').onclick=()=>emotePanel.hidden=true;
  emotePanel.querySelector('.training-wide').onclick=()=>{activeEmote=null;play(idleClip);};
  const emoteButton=document.createElement('button');emoteButton.className='training-menu-button';emoteButton.textContent='الحركات والرقصات';emoteButton.onclick=()=>{emotePanel.hidden=!emotePanel.hidden;};root.append(emoteButton);
  const settingsPanel=document.createElement('div');settingsPanel.className='training-panel training-settings';settingsPanel.hidden=true;
  settingsPanel.innerHTML='<div class="training-panel-head"><b>إعدادات التدريب</b><button type="button">✕</button></div><label>حساسية الكاميرا <input data-key="sensitivity" type="range" min=".2" max="2" step=".05"></label><label>سرعة المشي <input data-key="walk" type="range" min="1.5" max="5" step=".1"></label><label>سرعة الركض <input data-key="run" type="range" min="3" max="9" step=".1"></label><label>حجم عصا التحكم <input data-key="stickSize" type="range" min="90" max="170" step="2"></label><label>شفافية الأزرار <input data-key="hudOpacity" type="range" min=".35" max="1" step=".05"></label><label>معدل الإطارات <select data-key="fps"><option>30</option><option>45</option><option>60</option></select></label><label>جودة الرسومات <select data-key="quality"><option value="ultra">فائقة</option><option value="high">عالية جداً</option></select></label><label><input data-key="shadows" type="checkbox"> الظلال</label><button class="training-wide" type="button">استعادة الافتراضي</button>';
  root.append(settingsPanel);
  // Keep training minimal: original avatar editor remains unchanged; only terrain, third-person camera and walking are exposed.
  root.querySelector('#training-run').style.display='';
  root.querySelector('.training-help').style.display='none';
  emoteButton.style.display='none';
  const settingsButton=document.createElement('button');settingsButton.className='training-menu-button training-settings-button';settingsButton.textContent='⚙ الإعدادات';settingsButton.onclick=()=>{settingsPanel.hidden=!settingsPanel.hidden;};root.append(settingsButton);
  const defaults={sensitivity:1,walk:2.8,run:6,stickSize:124,hudOpacity:.78,fps:60,quality:'ultra',shadows:true};
  // Locked to the user's approved third-person framing; gameplay and saved settings cannot zoom it.
  const CAMERA_FOLLOW_DISTANCE=3.6, CAMERA_TARGET_HEIGHT=1.40, CAMERA_FOV=62;
  let settings={...defaults};try{const saved=JSON.parse(localStorage.getItem('avatar-training-settings')||'{}');settings={...defaults,...saved};}catch{}
  const saveSettings=()=>{try{localStorage.setItem('avatar-training-settings',JSON.stringify(settings));}catch{}};
  const applySettings=()=>{settingsPanel.querySelectorAll('[data-key]').forEach(el=>{const k=el.dataset.key;if(el.type==='checkbox')el.checked=!!settings[k];else el.value=settings[k];});const scale=settings.quality==='ultra'?2:1.5;renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,scale));renderer.shadowMap.enabled=!!settings.shadows;sun.castShadow=!!settings.shadows;camera.fov=CAMERA_FOV;camera.zoom=1;camera.updateProjectionMatrix();stick.style.width=stick.style.height=settings.stickSize+'px';root.querySelector('.training-stick-knob').style.width=root.querySelector('.training-stick-knob').style.height=Math.round(settings.stickSize*.42)+'px';root.querySelectorAll('.training-actions button,.training-menu-button').forEach(el=>el.style.opacity=String(settings.hudOpacity));};
  settingsPanel.querySelectorAll('[data-key]').forEach(el=>el.addEventListener('input',()=>{settings[el.dataset.key]=el.type==='checkbox'?el.checked:(el.tagName==='SELECT'?(el.dataset.key==='fps'?Number(el.value):el.value):Number(el.value));applySettings();saveSettings();}));
  settingsPanel.querySelector('.training-panel-head button').onclick=()=>settingsPanel.hidden=true;
  settingsPanel.querySelector('.training-wide').onclick=()=>{settings={...defaults};applySettings();saveSettings();};applySettings();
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
    if (stickEngaged || inputLen > .10) {
      moving = true;
      lastMoveInputAt = now;
    } else {
      moving = false;
    }
    if (moving && activeEmote) activeEmote = null;

    if (moving) {
      // Keep the avatar moving for as long as the joystick remains outside
      // the dead zone. Animation selection is stable and never resets per frame.
      const speed = sprint ? settings.run : settings.walk;
      // Preserve the original avatar-relative movement controls.
      const playerYaw = avatar.rotation.y;
      const forward = new THREE.Vector3(Math.sin(playerYaw), 0, Math.cos(playerYaw));
      const right = new THREE.Vector3(Math.cos(playerYaw), 0, -Math.sin(playerYaw));
      direction.copy(forward).multiplyScalar(inputZ).addScaledVector(right, inputX).normalize();
      avatar.position.x += direction.x * speed * Math.min(1, inputLen) * dt;
      avatar.position.z += direction.z * speed * Math.min(1, inputLen) * dt;
      // Face the actual travel vector (local +Z is forward in this avatar root).
      avatar.rotation.y = Math.atan2(direction.x, direction.z);
      const locomotion = sprint ? runClip : walkClip;
      if (locomotion) {
        proceduralGait = false;
        play(locomotion);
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
    for (const saved of stableNodeTransforms) {
      saved.node.position.copy(saved.position);
      saved.node.quaternion.copy(saved.quaternion);
      saved.node.scale.copy(saved.scale);
    }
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

    // Close camera framing the lower half of the avatar only.
    // The 360-degree orbit remains independent and centered on the avatar.
    const followDistance = 1.45;
    // Keep the same camera rig in idle, walk and run. Follow player turns with
    // angular damping instead of instantly rotating the camera with avatar.rotation.
    const yawDelta = Math.atan2(
      Math.sin(avatar.rotation.y - cameraFollowYaw),
      Math.cos(avatar.rotation.y - cameraFollowYaw)
    );
    cameraFollowYaw += yawDelta * (1 - Math.exp(-10 * dt));
    const orbitYaw = cameraFollowYaw + cameraYaw;
    target.set(avatar.position.x, floor + 0.75, avatar.position.z);
    const horizontalDistance = followDistance * Math.cos(CAMERA_PITCH);
    desiredCamera.set(
      target.x - Math.sin(orbitYaw) * horizontalDistance,
      target.y + Math.sin(CAMERA_PITCH) * followDistance,
      target.z - Math.cos(orbitYaw) * horizontalDistance
    );
    camera.position.copy(desiredCamera);
    camera.lookAt(target);
    if (now - lastDraw >= 1000 / settings.fps) { renderer.render(scene, camera); lastDraw = now; }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return exit;
}
