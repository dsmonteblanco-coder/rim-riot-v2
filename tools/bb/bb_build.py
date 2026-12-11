# Rim Riot: build assets/hooper_bb.glb in headless Blender (bpy 5.x on Python 3.11).
#
#   python bb_build.py work/hooper.plain.glb work/rig.json work/src.json work/hooper_bb.raw.glb bb_report.json   (see README.md)
#
# Inputs: the hooper rig (mixamorig skeleton), its rest pose (rig.json, glTF space) and the CMU takes resampled
# onto the game's event table (src.json, from tools/an/sample.mjs). All motion math is done in glTF space
# (Y up, the player faces +Z, his right is -X) with mathutils; Blender converts it onto its armature and exports.
#
# Clips and the contract with applyBb() in game.js:
#   bb_drib  1.80 s loop, right hand lowest (= release) at 0 / 0.9 / 1.8. Upper body only is used.
#   bb_xo    1.40 s, R hand release 0.2, L catch 0.5833, L release 1.1167. Upper body only is used.
#   bb_jump  take 0.47, release 0.70, land 0.95 (full body, in place)
#   bb_lay   start 0.20, take 0.88, release 1.23, land 1.33
#   bb_dunk  take 0.67, rim 0.88, hold 0.96, land 1.20
# applyBb() rotates the drib/xo trunk by CH = 40° / CHX = 35° about world X (Spine .5, Spine1 .8, Spine2 and below 1).
# Those two clips are authored in the final (in-game) space and then pre-rotated by the inverse here, so the game
# lands exactly on the authored pose.
import sys, json, math
ARGS = sys.argv[1:]; sys.argv = sys.argv[:1]
import bpy
from mathutils import Quaternion as Q, Vector as V, Matrix as M

RIG_GLB, RIG_JSON, SRC_JSON, OUT_GLB, OUT_REP = ARGS
rig = json.load(open(RIG_JSON)); src = json.load(open(SRC_JSON))
FPS = src['fps']; DT = 1.0 / FPS
D = math.pi / 180
def q4(a): return Q((a[3], a[0], a[1], a[2]))          # glTF xyzw -> mathutils wxyz
def ss(a, b, x):
    if b == a: return 1.0 if x >= b else 0.0
    t = min(1.0, max(0.0, (x - a) / (b - a))); return t * t * (3 - 2 * t)
def rot_between(a, b):
    a = a.normalized(); b = b.normalized(); return a.rotation_difference(b)

# ---------------- skeleton (glTF space) ----------------
PARENT = {}
for n, d in rig.items():
    for c in d['c']: PARENT[c] = n
ORDER = []
def walk(n):
    ORDER.append(n)
    for c in rig[n]['c']: walk(c)
walk('mixamorigHips')
REST_Q = {n: q4(rig[n]['r']) for n in rig}
REST_T = {n: V(rig[n]['t']) for n in rig}
SRC_BONES = src['bones']

def fk(lq, hp):
    """local quats (dict, missing = rest) + hips position -> world rot/pos dicts."""
    R, P = {}, {}
    for n in ORDER:
        q = lq.get(n, REST_Q[n])
        if n == 'mixamorigHips': R[n] = q.copy(); P[n] = V(hp)
        else:
            p = PARENT[n]; R[n] = R[p] @ q; P[n] = P[p] + R[p] @ REST_T[n]
    return R, P
def locals_from_world(R, names):
    out = {}
    for n in names:
        p = PARENT.get(n); out[n] = R[n].copy() if p is None else R[p].inverted() @ R[n]
    return out

RR0, RP0 = fk({}, rig['mixamorigHips']['t'])
HIP0 = RP0['mixamorigHips'].copy()
leg = lambda s: (RP0['mixamorig%sLeg' % s] - RP0['mixamorig%sUpLeg' % s]).length + (RP0['mixamorig%sFoot' % s] - RP0['mixamorig%sLeg' % s]).length
SRC_LEG = 0.4616 + 0.4039           # CMU skeleton (hooper_mocap.glb) knee + shin
KL = leg('Left') / SRC_LEG
ANK0 = {'Left': RP0['mixamorigLeftFoot'].y, 'Right': RP0['mixamorigRightFoot'].y}
TOE0 = {'Left': RP0['mixamorigLeftToeBase'].y, 'Right': RP0['mixamorigRightToeBase'].y}
REP = {'kL': KL, 'hip0': list(HIP0), 'clips': {}}

# ---------------- generic helpers on frame lists ----------------
def gauss_smooth_q(seq, sigma, cyclic=False):
    """zero-phase Gaussian low-pass on a quaternion sequence (hemisphere-aligned, renormalised)."""
    n = len(seq); s = [seq[0].copy()]
    for q in seq[1:]:
        q = q.copy()
        if q.dot(s[-1]) < 0: q.negate()
        s.append(q)
    r = int(math.ceil(3 * sigma)); w = [math.exp(-0.5 * (k / sigma) ** 2) for k in range(-r, r + 1)]
    out = []
    for i in range(n):
        acc = [0.0, 0.0, 0.0, 0.0]; ws = 0.0
        for k in range(-r, r + 1):
            j = i + k
            if cyclic: j %= (n - 1)        # last frame duplicates frame 0
            elif j < 0 or j >= n: j = min(n - 1, max(0, j))
            q = s[j]
            if q.dot(s[i]) < 0: q = -q
            acc = [acc[0] + w[k + r] * q.w, acc[1] + w[k + r] * q.x, acc[2] + w[k + r] * q.y, acc[3] + w[k + r] * q.z]; ws += w[k + r]
        out.append(Q(acc).normalized())
    if cyclic: out[-1] = out[0].copy()
    return out
def gauss_smooth_f(seq, sigma, cyclic=False):
    n = len(seq); r = int(math.ceil(3 * sigma)); w = [math.exp(-0.5 * (k / sigma) ** 2) for k in range(-r, r + 1)]
    out = []
    for i in range(n):
        a = 0.0; ws = 0.0
        for k in range(-r, r + 1):
            j = i + k
            j = (j % (n - 1)) if cyclic else min(n - 1, max(0, j))
            a += w[k + r] * seq[j]; ws += w[k + r]
        out.append(a / ws)
    if cyclic: out[-1] = out[0]
    return out

def two_bone_ik(R, P, up, mid, end, T, pole_pt):
    """analytic 2-bone IK in world space (no solver iteration -> no frame-to-frame jitter). Returns new world rots of up/mid
    (end keeps its world rotation through the caller) and the reach error."""
    H, K, A = P[up], P[mid], P[end]
    a, b = (K - H).length, (A - K).length
    dv = T - H; d0 = dv.length
    d = min(max(d0, abs(a - b) + 1e-4), (a + b) * 0.9995)
    u = dv.normalized()
    pv = (pole_pt - H); pv = pv - u * pv.dot(u)
    if pv.length < 1e-6: pv = V((0, 0, 1)) - u * u.z
    pv.normalize()
    ca = (a * a + d * d - b * b) / (2 * a * d); sa = math.sqrt(max(0.0, 1 - ca * ca))
    K2 = H + u * (a * ca) + pv * (a * sa)
    r1 = rot_between(K - H, K2 - H)
    Rup = r1 @ R[up]
    Rmid1 = r1 @ R[mid]
    A1 = K2 + r1 @ (A - K)
    r2 = rot_between(A1 - K2, (H + u * d) - K2)
    Rmid = r2 @ Rmid1
    return Rup, Rmid, max(0.0, d0 - d)

def bone_axis(n):  # direction of the bone in its own local frame (to the centre-line child)
    cs = rig[n]['c']
    c = next((x for x in cs if 'Middle1' in x), cs[0] if cs else None)
    return V(rig[c]['t']).normalized() if c else V((0, 1, 0))

# ---------------- frame builders ----------------
def frames_from_src(name):
    F = src['clips'][name]['frames']
    out = []
    for fr in F:
        lq = {n: q4(fr['q'][n]) for n in SRC_BONES}
        out.append({'q': lq, 'hp': V(fr['hp'])})
    return out

UP_RE = ('Spine', 'Neck', 'Head', 'Shoulder', 'Arm', 'Hand')
def is_up(n): return any(k in n for k in UP_RE)

def retarget_full(F):
    """CMU -> hooper: locals copy (identical rest rotations), hips XZ pinned to rest (in place), hips Y from the
    source relative motion scaled by leg length, heading removed per frame (the game owns facing and removes it too)."""
    out = []
    for fr in F:
        lq = dict(fr['q'])
        hp = V((HIP0.x, HIP0.y + (fr['hp'][1] - src['srcRest']['hipsY']) * KL, HIP0.z))
        fv = lq['mixamorigHips'] @ V((0, 0, 1)); yaw = math.atan2(fv.x, fv.z)
        lq['mixamorigHips'] = Q(V((0, 1, 0)), -yaw) @ lq['mixamorigHips']
        out.append({'q': lq, 'hp': hp})
    return out

def smooth_frames(F, sigma, cyclic=False, names=None):
    names = names or SRC_BONES
    for n in names:
        seq = gauss_smooth_q([fr['q'].get(n, REST_Q[n]) for fr in F], sigma, cyclic)
        for fr, q in zip(F, seq): fr['q'][n] = q
    ys = gauss_smooth_f([fr['hp'].y for fr in F], sigma, cyclic)
    for fr, y in zip(F, ys): fr['hp'].y = y

def floor_align(F):
    """shift hips so the planted feet stand on the hooper's floor (rest ankle/toe heights)."""
    clear = []
    for fr in F:
        R, P = fk(fr['q'], fr['hp'])
        clear.append(min(min(P['mixamorig%sToeBase' % s].y - TOE0[s], P['mixamorig%sFoot' % s].y - ANK0[s]) for s in ('Left', 'Right')))
    lo = sorted(clear)[: max(3, len(clear) // 4)]
    off = sorted(lo)[len(lo) // 2]
    for fr in F: fr['hp'].y -= off
    return off

def foot_lock(F, rep, drift_until=None, detect=None):
    """contact detection + per-contact linear fit (a planted foot is fixed, or moves at one constant speed when the
    take is in place and the body travels) + analytic leg IK; the foot keeps its world orientation; no floor penetration."""
    n = len(F); info = {}
    W = [fk(fr['q'], fr['hp']) for fr in F]
    for s in ('Left', 'Right'):
        up, mid, end, toe = ['mixamorig' + s + k for k in ('UpLeg', 'Leg', 'Foot', 'ToeBase')]
        ank = [W[i][1][end].copy() for i in range(n)]
        tc = [min(W[i][1][toe].y - TOE0[s], W[i][1][end].y - ANK0[s]) for i in range(n)]
        sp = [0.0] * n
        for i in range(n):
            a, b = max(0, i - 1), min(n - 1, i + 1)
            d = W[b][1][toe] - W[a][1][toe]; sp[i] = math.hypot(d.x, d.z) / ((b - a) * DT)
        td = detect[s] if detect else tc                              # detection on the un-lifted take
        base = sorted(td)[max(0, n // 10)]                           # this foot's own floor (markers sit a few cm apart)
        thr = 0.065 if drift_until is not None else 0.04             # the CMU layup's right-foot marker rides ~6 cm high
        c = [td[i] < base + thr for i in range(n)]                   # height only: in-place takes slide at running speed
        # close short gaps, drop short contacts
        for i in range(1, n - 1):
            if not c[i]:
                j = i
                while j < n and not c[j]: j += 1
                if 0 < i and j < n and c[i - 1] and j - i <= 3:
                    for k in range(i, j): c[k] = True
        spans, i = [], 0
        while i < n:
            if c[i]:
                j = i
                while j + 1 < n and c[j + 1]: j += 1
                if j - i + 1 >= 4: spans.append([i, j])
                i = j + 1
            else: i += 1
        target = [None] * n; wgt = [0.0] * n
        R8 = 6
        fits = []
        for a, b in spans:
            ts = list(range(a, b + 1)); tm = sum(ts) / len(ts)
            mx = sum(ank[k].x for k in ts) / len(ts); mz = sum(ank[k].z for k in ts) / len(ts)
            den = sum((k - tm) ** 2 for k in ts) or 1
            vx = sum((k - tm) * (ank[k].x - mx) for k in ts) / den; vz = sum((k - tm) * (ank[k].z - mz) for k in ts) / den
            speed = math.hypot(vx, vz) * FPS
            if speed < 0.25 or drift_until is None or a * DT > drift_until - 0.15: vx = vz = 0.0   # planted unless an approach step
            ax = az = 0.0
            if vx or vz:   # approach step on an in-place take: constant deceleration fit (jump-stop), not a lock
                den2 = sum(((k - tm) ** 2 - den / len(ts)) ** 2 for k in ts) or 1
                ax = sum(((k - tm) ** 2 - den / len(ts)) * (ank[k].x - mx) for k in ts) / den2
                az = sum(((k - tm) ** 2 - den / len(ts)) * (ank[k].z - mz) for k in ts) / den2
            fits.append({'t0': round(a * DT, 3), 't1': round(b * DT, 3), 'drift_mps': round(math.hypot(vx, vz) * FPS, 3)})
            for k in range(max(0, a - R8), min(n, b + R8 + 1)):
                w = 1.0 if a <= k <= b else (ss(a - R8, a, k) if k < a else 1 - ss(b, b + R8, k))
                if w > wgt[k]:
                    kk = min(max(k, a), b)
                    q2 = (kk - tm) ** 2 - den / len(ts)
                    wgt[k] = w; target[k] = V((mx + vx * (kk - tm) + ax * q2, ank[k].y - tc[k], mz + vz * (kk - tm) + az * q2))   # on the floor
        maxerr = 0.0; slide_before = []
        for a, b in spans:
            for k in range(a + 1, b + 1):
                d = ank[k] - ank[k - 1]; slide_before.append(math.hypot(d.x, d.z) * FPS)
        for i in range(n):
            R, P = W[i]
            T = ank[i].copy()
            if target[i] is not None: T = T.lerp(target[i], wgt[i])
            T.y += max(0.0, -(T.y - ank[i].y + tc[i]))   # never through the floor
            if (T - ank[i]).length < 1e-6: continue
            foot_world = R[end].copy()
            knee_pole = P[mid] + (P[mid] - (P[up] + P[end]) * 0.5).normalized() * 0.3
            Rup, Rmid, err = two_bone_ik(R, P, up, mid, end, T, knee_pole)
            maxerr = max(maxerr, err)
            F[i]['q'][up] = R[PARENT[up]].inverted() @ Rup
            F[i]['q'][mid] = Rup.inverted() @ Rmid
            F[i]['q'][end] = Rmid.inverted() @ foot_world
        info[s] = {'contacts': fits, 'ik_reach_err_m': round(maxerr, 4),
                   'slide_before_p95_mps': round(sorted(slide_before)[int(0.95 * (len(slide_before) - 1))], 3) if slide_before else 0}
    rep['feet'] = info

# ---------------- drib / xo authoring (final in-game space) ----------------
H0 = HIP0
LOW, TOP = H0.y - 0.40, H0.y - 0.12
def drib_phase(tau):
    ph = (tau / 0.9) % 1.0
    u = ph + 0.9 * math.sin(2 * math.pi * ph) / (2 * math.pi)        # quick push through the bottom, dwell at the top
    return u
def hand_R(tau):
    u = drib_phase(tau); c = (1 - math.cos(2 * math.pi * u)) / 2       # 0 at the low point, 1 at the top
    y = LOW + (TOP - LOW) * c
    x = H0.x - 0.34 - 0.02 * (1 - c)
    z = H0.z + 0.30 - 0.08 * c
    pitch = 15 + 40 * (1 - c)                                         # wrist: flexed at release, level at the top
    return V((x, y, z)), pitch
def mirror(v): return V((2 * H0.x - v.x, v.y, v.z))
GUARD_L = V((H0.x + 0.25, H0.y - 0.02, H0.z + 0.30))
GUARD_R = mirror(GUARD_L)
GPOLE_L = V((0.45, -0.35, -0.82)).normalized(); GPOLE_R = V((-0.45, -0.35, -0.82)).normalized()
def level_head(fr, keep=0.3):
    """eyes up the floor: keep only 30% of the CMU dribbler's look-down"""
    R, P = fk(fr['q'], fr['hp'])
    f = R['mixamorigHead'] @ V((0, 0, 1)); pitch = math.atan2(-f.y, math.hypot(f.x, f.z))
    Rn = Q(V((1, 0, 0)), -(1 - keep) * pitch * 0.4) @ R['mixamorigNeck']
    Rh = Q(V((1, 0, 0)), -(1 - keep) * pitch) @ R['mixamorigHead']
    fr['q']['mixamorigNeck'] = R['mixamorigSpine2'].inverted() @ Rn; fr['q']['mixamorigHead'] = Rn.inverted() @ Rh

def hand_frame(fingers, palm):
    f = fingers.normalized(); p = (palm - f * palm.dot(f)).normalized(); x = f.cross(p)
    return M((x, f, p)).transposed().to_quaternion()                  # columns: local X, Y = fingers, Z = palm
def drib_hand_rot(pitch, side, inward=0.0):
    fwd, down, out = V((0, 0, 1)), V((0, -1, 0)), V((-1 if side == 'Right' else 1, 0, 0))
    f = fwd * math.cos(pitch * D) + down * math.sin(pitch * D)
    p = down * math.cos(pitch * D) - fwd * math.sin(pitch * D)
    p = (p - out * inward).normalized()
    return hand_frame(f, p)
def guard_hand_rot(side):
    inward = V((1 if side == 'Right' else -1, 0, 0))
    f = V((0, -0.55, 1.0)).normalized()
    return hand_frame(f, inward)

def solve_arm(fr, side, T, hand_world, pole_dir=None, w=1.0):
    """2-bone arm IK. pole_dir=None: the elbow keeps the take's own bend plane (continuous when the IK fades in/out).
    hand_world=None: the hand keeps its local rotation (no twist transfer). w blends the result with the take."""
    R, P = fk(fr['q'], fr['hp'])
    up, mid, end = ['mixamorig' + side + k for k in ('Arm', 'ForeArm', 'Hand')]
    if pole_dir is None: pole = P[mid] + (P[mid] - (P[up] + P[end]) * 0.5).normalized() * 0.3
    else: pole = P[up] + pole_dir * 0.5          # from the shoulder, so the elbow never inherits the previous pose
    q0 = {k: fr['q'][k].copy() for k in (up, mid, end)}
    Rup, Rmid, err = two_bone_ik(R, P, up, mid, end, T, pole)
    if hand_world is None:
        fr['q'][up] = R[PARENT[up]].inverted() @ Rup; fr['q'][mid] = Rup.inverted() @ Rmid
    else:
        # forearm twist: move the hand's roll into the forearm (pronation lives there; the rig has no twist bones)
        axF = bone_axis(mid); axH = bone_axis(end)
        hl = Rmid.inverted() @ hand_world
        rel = REST_Q[end].inverted() @ hl
        vv = V((rel.x, rel.y, rel.z)); dd = vv.dot(axH)
        tw = Q((rel.w, axH.x * dd, axH.y * dd, axH.z * dd))
        tw = tw.normalized() if tw.magnitude > 1e-9 else Q()
        ang = 2 * math.atan2(V((tw.x, tw.y, tw.z)).length, tw.w)
        if ang > math.pi: ang -= 2 * math.pi
        if V((tw.x, tw.y, tw.z)).dot(axH) < 0: ang = -ang
        axHinF = (REST_Q[end] @ axH); sgn = 1 if axHinF.dot(axF) >= 0 else -1
        Rmid = Rmid @ Q(axF, sgn * ang)
        fr['q'][up] = R[PARENT[up]].inverted() @ Rup
        fr['q'][mid] = Rup.inverted() @ Rmid
        fr['q'][end] = Rmid.inverted() @ hand_world
    if w < 1.0:
        for k in (up, mid, end): fr['q'][k] = q0[k].slerp(fr['q'][k], w)
    return err

def precomp(F, chest_deg):
    """inverse of applyBb's trunk rotation: source world = Rx(-chest*f) · final world."""
    SPF = {'mixamorigSpine': 0.5, 'mixamorigSpine1': 0.8}
    under = set()
    def mark(n):
        under.add(n)
        for c in rig[n]['c']: mark(c)
    mark('mixamorigSpine2')
    for fr in F:
        R, P = fk(fr['q'], fr['hp'])
        R2 = dict(R)
        for n in ORDER:
            f = SPF.get(n, 1.0 if n in under else 0.0)
            if f: R2[n] = Q(V((1, 0, 0)), -chest_deg * D * f) @ R[n]
        for n in ORDER:
            if n in SPF or n in under: fr['q'][n] = R2[PARENT[n]].inverted() @ R2[n]

def chest_pitch(fr):
    R, P = fk(fr['q'], fr['hp'])
    v = (P['mixamorigNeck'] - P['mixamorigHips']).normalized()
    return math.degrees(math.atan2(v.z, v.y))

def build_drib(rep):
    F = frames_from_src('drib')
    # trunk sway from the CMU dribble; the arms are authored (the CMU arm does figure-eights, not a pound dribble)
    for fr in F:
        fr['q']['mixamorigHips'] = REST_Q['mixamorigHips'].copy(); fr['hp'] = H0.copy()
        for n in list(fr['q']):
            if not any(k in n for k in ('Spine', 'Neck', 'Head', 'Hips')): fr['q'][n] = REST_Q[n].copy()
    # loop: the take is sampled with a 0.3 s pre-roll; the last 0.3 s blends into the pre-roll, which runs straight into
    # frame 0, so the seam matches in pose and in speed (applyBb's loopFix then has nothing to spread)
    PRE = int(round(0.3 * FPS)); ext = F; n = len(ext) - PRE
    TR = ('mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2', 'mixamorigNeck', 'mixamorigHead')
    F = [{'q': {k: v.copy() for k, v in ext[i + PRE]['q'].items()}, 'hp': H0.copy()} for i in range(n)]
    for i in range(n - 1 - PRE, n):
        w = ss(n - 1 - PRE, n - 1, i)
        for k in TR: F[i]['q'][k] = ext[i + PRE]['q'][k].slerp(ext[i - (n - 1 - PRE)]['q'][k], w)
    smooth_frames(F, 2.0, cyclic=True, names=list(TR))
    # athletic chest: ~14° forward of the hips on average
    mean = sum(chest_pitch(fr) for fr in F) / n; add = (14 - mean)
    for fr in F: fr['q']['mixamorigSpine1'] = Q(V((1, 0, 0)), add * D * 0.5) @ fr['q']['mixamorigSpine1']; fr['q']['mixamorigSpine2'] = Q(V((1, 0, 0)), add * D * 0.5) @ fr['q']['mixamorigSpine2']
    # dribble height from the real (leaned) shoulder: 95% arm extension at release, 16 cm of hand travel
    global LOW, TOP
    reach = (RP0['mixamorigRightForeArm'] - RP0['mixamorigRightArm']).length + (RP0['mixamorigRightHand'] - RP0['mixamorigRightForeArm']).length
    sh = V((0, 0, 0))
    for fr in F: sh += fk(fr['q'], fr['hp'])[1]['mixamorigRightArm'] / n
    hx, hz = (H0.x - 0.35) - sh.x, (H0.z + 0.30) - sh.z
    LOW = sh.y - math.sqrt((0.95 * reach) ** 2 - hx * hx - hz * hz); TOP = LOW + 0.16
    rep.update({'hand_low_y': round(LOW, 3), 'hand_top_y': round(TOP, 3), 'shoulder': [round(x, 3) for x in sh]})
    for fr in F: level_head(fr)
    err = 0.0
    for i, fr in enumerate(F):
        t = i * DT
        pR, pitch = hand_R(t)
        err = max(err, solve_arm(fr, 'Right', pR, drib_hand_rot(pitch, 'Right'), V((-0.45, -0.6, -0.65)).normalized()))
        gl = GUARD_L + V((0, 0.012 * math.cos(2 * math.pi * t / 0.9), 0))
        err = max(err, solve_arm(fr, 'Left', gl, guard_hand_rot('Left'), GPOLE_L))
    F[-1] = {'q': {k: v.copy() for k, v in F[0]['q'].items()}, 'hp': F[0]['hp'].copy()}
    rep.update({'chest_final_mean_deg': round(sum(chest_pitch(fr) for fr in F) / n, 2), 'arm_ik_err_m': round(err, 4)})
    return F

def build_xo(drib_final, rep):
    DUR = 1.40; N = int(round(DUR * FPS)) + 1; nd = len(drib_final) - 1
    F = []
    for i in range(N):
        t = i * DT; k = int(round(((1.6 + t) % 1.8) * FPS)) % nd
        fr = {'q': {kk: v.copy() for kk, v in drib_final[k]['q'].items()}, 'hp': H0.copy()}
        # body follows the ball: turn and lean from the right side to the left
        yaw = (-4 + 10 * ss(0.05, 0.6, t)) * D; roll = (3 - 7 * ss(0.05, 0.6, t)) * D
        for nm, f in (('mixamorigSpine', 0.3), ('mixamorigSpine1', 0.35), ('mixamorigSpine2', 0.35)):
            fr['q'][nm] = Q(V((0, 1, 0)), yaw * f) @ Q(V((0, 0, 1)), roll * f) @ fr['q'][nm]
        fr['q']['mixamorigNeck'] = Q(V((0, 1, 0)), -yaw * 0.6) @ fr['q']['mixamorigNeck']
        F.append(fr)
    # right hand: push across (release 0.2), follow through, back to the off-hand guard
    keysR = []
    for t in (0.0, 0.05, 0.10, 0.15, 0.20):
        p, _ = hand_R(0.7 + t); w = ss(0.0, 0.2, t)
        keysR.append((t, V((p.x + (0.18) * w, p.y, p.z + 0.04 * w))))
    keysR += [(0.38, V((H0.x - 0.04, LOW + 0.10, H0.z + 0.32))), (0.62, V((H0.x - 0.22, H0.y - 0.10, H0.z + 0.26))), (0.85, GUARD_R), (DUR, GUARD_R)]
    def pchip3(keys, t):
        xs = [k[0] for k in keys]
        out = []
        for c in range(3):
            ys = [k[1][c] for k in keys]; n = len(xs)
            d = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(n - 1)]
            s = [d[0]] + [0.0 if d[i - 1] * d[i] <= 0 else 3 * (d[i - 1] + d[i]) / ((2 * d[i] + d[i - 1]) / d[i - 1] + (d[i] + 2 * d[i - 1]) / d[i]) for i in range(1, n - 1)] + [d[-1]]
            i = 0
            while i < n - 2 and t > xs[i + 1]: i += 1
            h = xs[i + 1] - xs[i]; u = min(1, max(0, (t - xs[i]) / h)); u2 = u * u; u3 = u2 * u
            out.append((2 * u3 - 3 * u2 + 1) * ys[i] + (u3 - 2 * u2 + u) * h * s[i] + (-2 * u3 + 3 * u2) * ys[i + 1] + (u3 - u2) * h * s[i + 1])
        return V(out)
    err = 0.0
    for i, fr in enumerate(F):
        t = i * DT
        # right
        pR = pchip3(keysR, t)
        if t <= 0.2:
            _, pitch = hand_R(0.7 + t); qR = drib_hand_rot(pitch, 'Right', inward=0.45 * ss(0.0, 0.2, t))
        else:
            qR = drib_hand_rot(55, 'Right', inward=0.45).slerp(guard_hand_rot('Right'), ss(0.2, 0.75, t))
        err = max(err, solve_arm(fr, 'Right', pR, qR, V((-0.45, -0.6, -0.65)).normalized().lerp(GPOLE_R, ss(0.4, 0.85, t)).normalized()))
        # left: guard -> catch (0.5833) -> push (release 1.1167) on the mirrored dribble path
        tau = t - 1.1167 + 0.9
        pD, pitch = hand_R(tau); pD = mirror(pD)
        w = ss(0.25, 0.45, t)
        pL = GUARD_L.lerp(pD, w)
        qL = guard_hand_rot('Left').slerp(drib_hand_rot(pitch, 'Left'), w)
        err = max(err, solve_arm(fr, 'Left', pL, qL, GPOLE_L.lerp(V((0.45, -0.6, -0.65)).normalized(), w).normalized()))
    rep.update({'arm_ik_err_m': round(err, 4)})
    return F

# ---------------- full-body clips ----------------
def overlay_dunk(F, rep):
    """one-hand dunk on the two-foot jump: the right hand rises over the rim by 0.88 (rim), holds to 0.96, throws down
    and forward (slam), and hands back to the take by 1.40. IK from the shoulder, so the reach is exact whatever the trunk does."""
    for i, fr in enumerate(F):
        t = i * DT
        w = ss(0.42, 0.86, t) * (1 - ss(1.08, 1.40, t))
        if w <= 0: continue
        R, P = fk(fr['q'], fr['hp'])
        sh = P['mixamorigRightArm']
        up = (R['mixamorigSpine2'] @ V((0, 1, 0))).normalized()                       # along the trunk
        fwd = V((0, 0, 1))
        reach = sh + (up * 0.56 + fwd * 0.22 + V((0.06, 0, 0))).normalized() * 0.62
        slam = sh + (up * 0.30 + fwd * 0.48 + V((0.06, 0, 0))).normalized() * 0.60
        tgt = reach.lerp(slam, ss(0.96, 1.06, t))
        solve_arm(fr, 'Right', tgt, None, None, w)
        # wrist: snap over at the slam (flex about the hand's own lateral axis), eased in and out with the reach
        flex = ss(0.94, 1.06, t) * (1 - ss(1.12, 1.40, t)) * 35 * D
        fr['q']['mixamorigRightHand'] = fr['q']['mixamorigRightHand'] @ Q(V((1, 0, 0)), flex)
        # off arm comes up for balance
        LT = P['mixamorigLeftArm'] + (up * 0.25 + fwd * 0.55 + V((0.12, 0, 0))).normalized() * 0.56
        solve_arm(fr, 'Left', LT, None, V((0.7, -0.6, 0.0)).normalized(), w)   # fixed elbow plane: the arm passes straight

FOOT0 = None
def leg_extent(fr):
    R, P = fk(fr['q'], fr['hp'])
    return P['mixamorigHips'].y - min(P['mixamorig%s%s' % (s, k)].y for s in ('Left', 'Right') for k in ('Foot', 'ToeBase'))
def build_full(key, rep, dunk=False, drift_until=None, lift_to=None):
    F = retarget_full(frames_from_src(key))
    smooth_frames(F, 1.5)
    if dunk: overlay_dunk(F, rep)
    if drift_until is not None:   # layup: its 0.1 s release->landing squeeze is the fastest leg motion; extra low-pass before the lock
        smooth_frames(F, 2.5, names=[n for n in SRC_BONES if any(k in n for k in ('UpLeg', 'Leg', 'Foot'))])
    rep['floor_offset_m'] = round(floor_align(F), 4)
    detect = None
    if lift_to is not None:   # applyBb takes BB.stand from bb_jump frame 0: start tall, ease into the gather
        detect = {}
        for s_ in ('Left', 'Right'):
            W = [fk(fr['q'], fr['hp'])[1] for fr in F]
            detect[s_] = [min(P['mixamorig%sToeBase' % s_].y - TOE0[s_], P['mixamorig%sFoot' % s_].y - ANK0[s_]) for P in W]
        d0 = lift_to - leg_extent(F[0])
        for i, fr in enumerate(F): fr['hp'].y += d0 * (1 - ss(0.0, 0.30, i * DT))
        rep['frame0_leg_extent'] = round(lift_to, 4)
    foot_lock(F, rep, drift_until, detect)
    smooth_frames(F, 0.8, names=[n for n in SRC_BONES if any(k in n for k in ('UpLeg', 'Leg', 'Foot'))])
    return F

# ---------------- Blender: import rig, write actions, export ----------------
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=RIG_GLB, guess_original_bind_pose=False)
arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
for o in list(bpy.data.objects):
    if o.type != 'ARMATURE': bpy.data.objects.remove(o, do_unlink=True)
for a in list(bpy.data.actions): bpy.data.actions.remove(a)
arm.animation_data_clear()
scn = bpy.context.scene; scn.render.fps = FPS; scn.render.fps_base = 1.0
Cv = M.Rotation(math.radians(90), 4, 'X')
AWi = arm.matrix_world.inverted()
def mat(q, p): m = q.to_matrix().to_4x4(); m.translation = p; return m
CORR = {}
for b in arm.data.bones:
    if b.name in RR0: CORR[b.name] = (AWi @ Cv @ mat(RR0[b.name], RP0[b.name])).inverted() @ b.matrix_local
for pb in arm.pose.bones: pb.rotation_mode = 'QUATERNION'

def write_action(name, F, bones):
    act = bpy.data.actions.new(name); act.use_fake_user = True
    arm.animation_data_create(); arm.animation_data.action = act
    prevq = {}
    for i, fr in enumerate(F):
        R, P = fk(fr['q'], fr['hp'])
        PM = {n: AWi @ Cv @ mat(R[n], P[n]) @ CORR[n] for n in CORR}
        for pb in arm.pose.bones:
            n = pb.name
            if n not in bones: continue
            b = pb.bone
            if b.parent: basis = (b.parent.matrix_local.inverted() @ b.matrix_local).inverted() @ (PM[b.parent.name].inverted() @ PM[n])
            else: basis = b.matrix_local.inverted() @ PM[n]
            q = basis.to_quaternion()
            if n in prevq and q.dot(prevq[n]) < 0: q.negate()
            prevq[n] = q
            pb.rotation_quaternion = q
            pb.keyframe_insert('rotation_quaternion', frame=i)
            if n == 'mixamorigHips':
                pb.location = basis.translation; pb.keyframe_insert('location', frame=i)
    arm.animation_data.action = None
    return act

ANIM = set(SRC_BONES)
rep_d = {}; DRIB = build_drib(rep_d)
rep_x = {}; XO = build_xo(DRIB, rep_x)
rep_d['chest_final_check_deg'] = round(chest_pitch(DRIB[0]), 2)
precomp(DRIB, 40.0); precomp(XO, 35.0)
REP['clips']['bb_drib'] = rep_d; REP['clips']['bb_xo'] = rep_x
CL = {'bb_drib': DRIB, 'bb_xo': XO}
SPEC = (('jump', 'bb_jump', False), ('lay', 'bb_lay', False), ('dunk', 'bb_dunk', True))
for key, nm, dk in SPEC:
    r = {}; CL[nm] = build_full(key, r, dk, 0.88 if key == 'lay' else None); REP['clips'][nm] = r
# in game: hips_y = H * L / L0 (L = hips-to-lowest-foot, L0 = bb_jump frame 0), so planted feet sit at L*(H/L0 - 1).
# Pick L0 so that this equals the rest foot height over every planted frame of the three takes (least squares).
FOOT0 = min(ANK0['Left'], TOE0['Left'], ANK0['Right'], TOE0['Right'])
Ls = []
for key, nm, dk in SPEC:
    for fr in CL[nm]:
        R, P = fk(fr['q'], fr['hp'])
        if min(P['mixamorig%s%s' % (s_, k)].y for s_ in ('Left', 'Right') for k in ('Foot', 'ToeBase')) < FOOT0 + 0.01: Ls.append(leg_extent(fr))
L0 = HIP0.y - FOOT0 - 0.002          # the rig standing tall (IK stops just short of a locked knee)
REP['stand'] = {'L0': round(L0, 4), 'planted_frames': len(Ls), 'L_range': [round(min(Ls), 3), round(max(Ls), 3)],
                'old_kH_foot_err_mm': [round((L * (HIP0.y / L0 - 1) - FOOT0) * 1000, 1) for L in (min(Ls), max(Ls))],
                'fixed_kH_foot_err_mm': [round(((HIP0.y - FOOT0) / L0 * (L - L0) + HIP0.y - L - FOOT0) * 1000, 1) for L in (min(Ls), max(Ls))]}
# (applyBb v4b measures the stance from the rest pose, so bb_jump keeps its natural athletic first frame)
for nm, F in CL.items():
    write_action(nm, F, ANIM); REP['clips'][nm]['frames'] = len(F); REP['clips'][nm]['dur'] = round((len(F) - 1) * DT, 4)
# keep the skeleton only (no mesh): applyBb reads node names, rest transforms and the clips
bpy.ops.export_scene.gltf(filepath=OUT_GLB, export_format='GLB', export_animations=True, export_animation_mode='ACTIONS',
                          export_force_sampling=True, export_optimize_animation_size=False, export_anim_slide_to_zero=False,
                          export_reset_pose_bones=True, export_skins=False, export_morph=False, export_def_bones=False,
                          export_frame_step=1)
json.dump(REP, open(OUT_REP, 'w'), indent=1)
print('BUILD OK', OUT_GLB)
