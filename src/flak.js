// Anti-aircraft guns: three at each airfield. They swing round toward the nearest enemy aircraft in range, fire a shell at where it will
// roughly be, and the shell bursts there in a flash and a lingering puff of black smoke. A burst hurts an aircraft in proportion to how
// close it is to the centre, and no single burst can finish an aircraft off. The host decides who fires at what and tells the others, who
// show the shells, the bursts and the sounds and look after their own aircraft's damage.
import * as THREE from 'three';
import { AIRFIELDS, H } from './world.js';
import { Parts, gunMaterial, makeFlash } from './guns.js';
import { flakFireSound, flakBurstSound } from './sound.js';

const HALF = Math.PI / 2, SPOTS = [[-118, -30], [118, -20], [0, 42]];            // where the guns stand, in each airfield's own frame
const RANGE = 150, MIN_ALT = 10, SHELL_SPEED = 300, BURST_R = 34, MAX_DMG = 27, EVERY = [2.6, 3.9], GUN_HP = 20, GUN_R = 3, REBUILD = 150;              // a few machine-gun hits (5 each) destroy a gun; it is rebuilt 150 s later
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const rand = (a, b) => a + Math.random() * (b - a);

function buildGun(side) {
  const c = side === 'ah' ? '#59645a' : '#6f7a5c', root = new THREE.Group(), yawG = new THREE.Group(), pitchG = new THREE.Group(), recoilG = new THREE.Group();
  root.add(yawG); yawG.position.y = 1.9; yawG.add(pitchG); pitchG.position.y = 0.5; pitchG.add(recoilG);
  const cyl = (r0, r1, h, n = 8) => new THREE.CylinderGeometry(r0, r1, h, n), box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  root.add(new Parts().add(new THREE.TorusGeometry(2.7, 0.55, 5, 12), '#c2b189', 0, 0.5, 0, HALF).add(cyl(1.8, 2.0, 0.5, 10), '#6b6d66', 0, 0.35, 0).add(cyl(0.4, 0.55, 1.5, 8), c, 0, 1.2, 0).mesh(gunMaterial));
  yawG.add(new Parts().add(box(2.4, 1.5, 0.12), c, 0, 0.5, 1.1).add(box(1.6, 0.9, 1.8), '#4d524d', 0, 0, 0.2).add(box(0.12, 1.1, 1.0), '#4d524d', 0.85, 0.5, -0.2).add(box(0.12, 1.1, 1.0), '#4d524d', -0.85, 0.5, -0.2).mesh(gunMaterial));
  pitchG.add(new Parts().add(box(0.8, 0.6, 1.1), '#3a3f3a', 0, 0, -0.3).add(cyl(0.34, 0.34, 1.4, 8), '#6a6e68', 0, 0, 1.2, HALF).mesh(gunMaterial));
  recoilG.add(new Parts().add(cyl(0.16, 0.13, 4.6, 8), '#2b2b2b', 0, 0, 3.4, HALF).add(cyl(0.2, 0.2, 0.5, 8), '#1c1c1c', 0, 0, 5.6, HALF).add(cyl(0.1, 0.1, 1.8, 6), '#9a9d96', 0.45, -0.25, 1.9, HALF).mesh(gunMaterial));
  const flash = makeFlash(2.6); flash.position.set(0, 0, 6.0); pitchG.add(flash);
  return { root, yawG, pitchG, recoilG, flash };
}

export function createFlak(scene, fx) {
  let clock = 0; const stats = { fired: 0, bursts: 0, closest: 1e9 };                                                            // the game's own clock, so the sim and the real thing agree
  const guns = [], shells = [], v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), lead = new THREE.Vector3();
  for (const side of ['it', 'ah']) {
    const f = AIRFIELDS[side], c = Math.cos(f.rot), s = Math.sin(f.rot);
    for (const [x, z] of SPOTS) {
      const wx = f.x + x * c - z * s, wz = f.z + x * s + z * c, m = buildGun(side), base = H(wx, wz);
      m.root.position.set(wx, base, wz); m.root.rotation.y = 0; scene.add(m.root);
      guns.push({ side, m, pos: new THREE.Vector3(wx, base + 2.4, wz), yaw: 0, pitch: 0.4, wantYaw: 0, wantPitch: 0.4, next: rand(1, 3), hp: GUN_HP, dead: false, deadAt: 0, cook: 0, nextPop: 0, recoil: 0, flashUntil: 0, id: guns.length });
    }
  }
  const aimAt = (g, p) => { v1.copy(p).sub(g.pos); g.wantYaw = Math.atan2(v1.x, v1.z); g.wantPitch = THREE.MathUtils.clamp(Math.atan2(v1.y, Math.hypot(v1.x, v1.z)), 0.05, 1.45); };
  // can the gun see the aircraft? The line between them must clear the ground all the way (hills and ridges block it)
  const clearShot = (from, to) => {
    const n = Math.max(2, Math.ceil(from.distanceTo(to) / 6));
    for (let i = 1; i < n; i++) { const u = i / n, x = from.x + (to.x - from.x) * u, z = from.z + (to.z - from.z) * u; if (from.y + (to.y - from.y) * u < H(x, z) + 1) return false; }
    return true;
  };
  const velOf = (p, out) => out.copy(p.local ? p.vdir : p.fwd).multiplyScalar(p.speed);

  // the burst: a bright flash, a sharp bang and a puff of black smoke that hangs in the sky for a few seconds
  function burst(pos, side, dev) {
    stats.bursts++; const d = pos.distanceTo(fx.camera.position); flakBurstSound(d);
    fx.light(pos, 5200, 0.32, 260, 2, '#ffd9a0');
    for (let i = 0; i < 5; i++) { const f = fx.puff(pos, i < 2 ? '#fff2b0' : '#ffa030', 3 + Math.random() * 3.5, 0.15 + Math.random() * 0.2, 0, 3); f.glow = true; }
    for (let i = 0; i < 9; i++) fx.puff(pos, i % 3 ? '#262422' : '#4a4743', 3.5 + Math.random() * 4.5, 3.5 + Math.random() * 3.5, 0.5 + Math.random() * 0.8, 6);
    for (let i = 0; i < 6; i++) { const f = fx.puff(pos, '#ffe49a', 0.25 + Math.random() * 0.25, 0.4 + Math.random() * 0.5, -3 - Math.random() * 6, 9); f.glow = true; }
    // the harm: in proportion to how close each of our own enemy aircraft is to the centre; never enough, on its own, to destroy one
    for (const p of fx.planes.values()) {
      if (!p.local || !p.alive || p.dying || p.team === side) continue;
      const r = p.pos.distanceTo(pos); stats.closest = Math.min(stats.closest, r); if (r >= BURST_R) continue;
      fx.hurt(p, MAX_DMG * (1 - r / BURST_R));
    }
  }
  function launch(e) {                                                   // a gun fires: e = { g: gun, b: burst point, tt: flight time }
    const g = guns[e.g]; if (!g) return; stats.fired++;
    const b = new THREE.Vector3(e.b[0], e.b[1], e.b[2]); aimAt(g, b); g.yaw = g.wantYaw; g.pitch = g.wantPitch;       // the barrel is pointing where it fires
    g.m.yawG.rotation.y = g.yaw; g.m.pitchG.rotation.x = -g.pitch; g.m.root.updateMatrixWorld(true);
    const mz = g.m.flash.getWorldPosition(new THREE.Vector3()); g.recoil = 1; g.flashUntil = clock + 0.07; g.m.flash.visible = true;
    flakFireSound(mz.distanceTo(fx.camera.position)); fx.light(mz, 900, 0.1, 80, 1, '#ffcf80');
    for (let i = 0; i < 4; i++) fx.puff(mz, i < 2 ? '#d8d4cc' : '#4a4743', 1.4 + Math.random() * 1.4, 0.8 + Math.random() * 0.8, 0.8, 1.5);
    shells.push({ a: mz, b, t0: clock, dur: Math.max(0.3, e.tt), side: g.side, last: 0 });
  }
  // a gun destroyed: a huge blast, then the ammunition cooks off, popping and spitting sparks, and the wreck burns for a while
  function kill(g) {
    if (g.dead) return; g.dead = true; g.deadAt = clock; g.cook = clock + 7; g.nextPop = clock + 0.35; g.m.yawG.visible = false;
    const p = g.pos.clone(); fx.explode(p); fx.light(p, 14000, 0.6, 520, 3, '#ffd9a0');
    for (let i = 0; i < 16; i++) { const f = fx.puff(p, ['#fff2b0', '#ffc24a', '#ff8a2a'][i % 3], 4 + Math.random() * 6, 0.5 + Math.random() * 0.8, 3 + Math.random() * 6, 9); f.glow = true; }
    for (let i = 0; i < 14; i++) fx.puff(p, i % 3 ? '#262422' : '#4a4743', 4 + Math.random() * 6, 3 + Math.random() * 4, 4 + Math.random() * 5, 8);
    for (let i = 0; i < 30; i++) { const f = fx.puff(p, '#ffe49a', 0.3 + Math.random() * 0.4, 0.8 + Math.random() * 1.6, 12 + Math.random() * 28, 14); f.glow = true; }
    for (let i = 0; i < 8; i++) fx.puff(p, '#3a2a1c', 0.8 + Math.random(), 1.2 + Math.random(), -14 - Math.random() * 10, 16);
    fx.say?.(g.side === fx.myTeam?.() ? 'One of our flak guns has been destroyed' : 'Enemy flak gun destroyed');
  }
  function revive(g) { g.dead = false; g.hp = GUN_HP; g.cook = 0; g.m.yawG.visible = true; g.next = clock + rand(1, 3); }
  const api = {
    guns, launch, stats, kill,
    // a round passing through a living gun: the index of the gun, or -1
    strike(a, b) {
      for (const g of guns) { if (g.dead) continue; v1.copy(b).sub(a); const l2 = v1.lengthSq() || 1e-6; v2.copy(g.pos).sub(a); const u = THREE.MathUtils.clamp(v2.dot(v1) / l2, 0, 1); v2.addScaledVector(v1, -u); if (v2.lengthSq() < GUN_R * GUN_R) return g.id; }
      return -1;
    },
    damage(i, amount) { const g = guns[i]; if (!g || g.dead) return; g.hp -= amount; if (g.hp <= 0) kill(g); },
    deadMask: () => guns.reduce((m, g, i) => m | (g.dead ? 1 << i : 0), 0),
    setDead(mask) { guns.forEach((g, i) => { const d = !!(mask & (1 << i)); if (d && !g.dead) kill(g); else if (!d && g.dead) revive(g); }); },
    aims: () => guns.map(g => [Math.round(g.yaw * 100) / 100, Math.round(g.pitch * 100) / 100]),
    setAims(a) { if (!Array.isArray(a)) return; a.forEach((v, i) => { const g = guns[i]; if (g && Array.isArray(v)) { g.wantYaw = +v[0] || 0; g.wantPitch = +v[1] || 0; } }); },
    update(now, dt, planes, host) {
      const wall = clock = now;
      for (const g of guns) {
        if (g.dead) {                                                     // the wreck: cooking-off ammunition, then a smouldering fire, and eventually a new gun
          if (clock < g.cook && clock >= g.nextPop) {
            g.nextPop = clock + rand(0.15, 0.55); const p = v1.copy(g.pos).add(v2.set((Math.random() - 0.5) * 4, Math.random() * 2, (Math.random() - 0.5) * 4)).clone();
            for (let i = 0; i < 4; i++) { const f = fx.puff(p, i % 2 ? '#fff2b0' : '#ff9a30', 1.6 + Math.random() * 2.4, 0.2 + Math.random() * 0.3, 2, 2.5); f.glow = true; }
            for (let i = 0; i < 6; i++) { const f = fx.puff(p, '#ffe49a', 0.2 + Math.random() * 0.2, 0.7 + Math.random() * 1.1, 10 + Math.random() * 26, 6); f.glow = true; }          // rounds going off, spitting sparks into the air
            fx.light(p, 2600, 0.14, 150, 1, '#ffc27a'); flakBurstSound(p.distanceTo(fx.camera.position) * 1.6);
            if (Math.random() < 0.4) { const hi = p.clone(); hi.y += 18 + Math.random() * 22; hi.x += (Math.random() - 0.5) * 30; hi.z += (Math.random() - 0.5) * 30; for (let i = 0; i < 5; i++) fx.puff(hi, i < 2 ? '#ffc060' : '#2a2826', 2.5 + Math.random() * 2.5, 1 + Math.random() * 2, 0.5, 3); }   // a shell flies off and bursts overhead
          }
          if (Math.random() < dt * 9) { const q = v1.copy(g.pos).add(v2.set((Math.random() - 0.5) * 3, 0.5, (Math.random() - 0.5) * 3)).clone(); const f = fx.puff(q, Math.random() < 0.6 ? '#ff8a2a' : '#ffc24a', 1.4 + Math.random() * 1.6, 0.6, 3.5, 1.2); f.glow = true; if (Math.random() < 0.7) fx.puff(q, '#2b2927', 3 + Math.random() * 3, 3, 5, 2); }
          if (host && clock - g.deadAt > REBUILD) revive(g);
          continue;
        }
        if (host) {                                                       // the host picks a target for each gun that is ready
          let tgt = null, bd = RANGE;
          for (const p of planes.values()) {
            if (!p.alive || p.dying || p.onGround || p.team === g.side) continue;
            const d = p.pos.distanceTo(g.pos); if (d < bd && p.pos.y - H(p.pos.x, p.pos.z) > MIN_ALT && clearShot(g.pos, p.pos)) { bd = d; tgt = p; }
          }
          if (tgt) {
            const t = bd / SHELL_SPEED, vel = velOf(tgt, v2); lead.copy(tgt.pos).addScaledVector(vel, t);            // roughly where it will be when the shell arrives
            const err = 4 + bd * 0.07;                                    // the aim is only approximate, worse the further away
            lead.x += (Math.random() - 0.5) * 2 * err; lead.y += (Math.random() - 0.5) * 2 * err; lead.z += (Math.random() - 0.5) * 2 * err;
            aimAt(g, lead);
            if (now >= g.next && Math.abs(wrap(g.wantYaw - g.yaw)) < 0.08 && Math.abs(g.wantPitch - g.pitch) < 0.08) {
              g.next = now + rand(EVERY[0], EVERY[1]); const e = { t: 'fl', g: g.id, b: [+lead.x.toFixed(1), +lead.y.toFixed(1), +lead.z.toFixed(1)], tt: +(lead.distanceTo(g.pos) / SHELL_SPEED).toFixed(2) };
              fx.send(e); launch(e);
            }
          } else { g.wantPitch = 0.45; if (now > g.next) g.next = now + 1; }
        }
        g.yaw += wrap(g.wantYaw - g.yaw) * Math.min(1, 3.2 * dt); g.pitch += (g.wantPitch - g.pitch) * Math.min(1, 3.2 * dt);
        g.m.yawG.rotation.y = g.yaw; g.m.pitchG.rotation.x = -g.pitch;
        g.recoil *= Math.exp(-5 * dt); g.m.recoilG.position.z = -0.7 * g.recoil; g.m.flash.visible = wall < g.flashUntil;
      }
      for (let i = shells.length - 1; i >= 0; i--) {                      // shells in flight, and the burst where each ends
        const s = shells[i], u = (wall - s.t0) / s.dur;
        if (u >= 1) { shells.splice(i, 1); burst(s.b, s.side); continue; }
        v1.copy(s.a).lerp(s.b, u); if (wall - s.last > 0.04) { s.last = wall; fx.puff(v1, '#3a3836', 0.7, 0.7, 0, 0.2); }
      }
    },
  };
  return api;
}
