// SGP4 and SDP4, the propagators the US Space Force's element sets are made
// for: given a satellite's mean elements at their epoch, its position and
// velocity some minutes later, in the TEME frame (true equator, mean equinox)
// in km and km/s. Written from the published algorithm, Spacetrack Report #3
// (Hoots and Roehrich, 1980) as revised by Vallado, Crawford, Hujsak and
// Kelso, "Revisiting Spacetrack Report #3" (AIAA 2006-6753), with its later
// fixes, in its "improved" operation mode and with the WGS-72 constants the
// element sets assume. src/sky/NOTICE.md says where it comes from.
//
// The variable names are the report's own (cc1, xmcof, d2201 and the rest),
// so each line can be read against the published code. tests/satellites.test.ts
// checks it against Vallado's verification vectors and the ISS.

export type Satrec = {
  id: number
  // the epoch as a Julian date, and as days since 1949 December 31 0h
  jdEpoch: number
  epochDays: number
  isDeep: boolean
  isimp: boolean
  error: number
  // mean elements at epoch, radians and radians per minute
  bstar: number
  ecco: number
  argpo: number
  inclo: number
  mo: number
  noKozai: number
  noUnkozai: number
  nodeo: number
  // near earth
  aycof: number
  con41: number
  cc1: number
  cc4: number
  cc5: number
  d2: number
  d3: number
  d4: number
  delmo: number
  eta: number
  argpdot: number
  omgcof: number
  sinmao: number
  t2cof: number
  t3cof: number
  t4cof: number
  t5cof: number
  x1mth2: number
  x7thm1: number
  mdot: number
  nodedot: number
  xlcof: number
  xmcof: number
  nodecf: number
  // deep space
  irez: number
  d2201: number
  d2211: number
  d3210: number
  d3222: number
  d4410: number
  d4422: number
  d5220: number
  d5232: number
  d5421: number
  d5433: number
  dedt: number
  del1: number
  del2: number
  del3: number
  didt: number
  dmdt: number
  dnodt: number
  domdt: number
  e3: number
  ee2: number
  peo: number
  pgho: number
  pho: number
  pinco: number
  plo: number
  se2: number
  se3: number
  sgh2: number
  sgh3: number
  sgh4: number
  sh2: number
  sh3: number
  si2: number
  si3: number
  sl2: number
  sl3: number
  sl4: number
  gsto: number
  xfact: number
  xgh2: number
  xgh3: number
  xgh4: number
  xh2: number
  xh3: number
  xi2: number
  xi3: number
  xl2: number
  xl3: number
  xl4: number
  xlamo: number
  zmol: number
  zmos: number
  // the resonance integrator's state, carried from one call to the next
  atime: number
  xli: number
  xni: number
}

// The mean elements an element set gives: degrees, revolutions per day, the
// drag term B* in inverse Earth radii, and the epoch in ms since 1970.
export type MeanElements = {
  id: number
  epochMs: number
  meanMotion: number
  eccentricity: number
  inclination: number
  raan: number
  argPerigee: number
  meanAnomaly: number
  bstar: number
}

export type State = { r: readonly [number, number, number]; v: readonly [number, number, number] }

const PI = Math.PI
const TWO_PI = 2 * Math.PI
const DEG = Math.PI / 180
const X2O3 = 2 / 3

// WGS-72, the constants SGP4's element sets are fitted with.
export const EARTH_RADIUS_KM = 6378.135
const MU = 398600.8
const XKE = 60 / Math.sqrt((EARTH_RADIUS_KM * EARTH_RADIUS_KM * EARTH_RADIUS_KM) / MU)
const J2 = 0.001082616
const J3 = -0.00000253881
const J4 = -0.00000165597
const J3OJ2 = J3 / J2
const VKM_PER_SEC = (EARTH_RADIUS_KM * XKE) / 60

// A fmod that keeps the sign of the dividend, as C's does.
const fmod = (value: number, by: number) => value % by

export const julianDate = (ms: number): number => ms / 86400000 + 2440587.5

// Greenwich mean sidereal time (IAU 1982), radians, for a UT1 Julian date:
// the angle that turns TEME into the Earth's own frame.
export function gstime(jdut1: number): number {
  const tut1 = (jdut1 - 2451545.0) / 36525.0
  let temp = -6.2e-6 * tut1 * tut1 * tut1 + 0.093104 * tut1 * tut1 + (876600.0 * 3600 + 8640184.812866) * tut1 + 67310.54841
  temp = fmod((temp * DEG) / 240.0, TWO_PI)
  return temp < 0 ? temp + TWO_PI : temp
}

function blank(id: number): Satrec {
  return {
    id, jdEpoch: 0, epochDays: 0, isDeep: false, isimp: false, error: 0,
    bstar: 0, ecco: 0, argpo: 0, inclo: 0, mo: 0, noKozai: 0, noUnkozai: 0, nodeo: 0,
    aycof: 0, con41: 0, cc1: 0, cc4: 0, cc5: 0, d2: 0, d3: 0, d4: 0, delmo: 0, eta: 0, argpdot: 0, omgcof: 0, sinmao: 0,
    t2cof: 0, t3cof: 0, t4cof: 0, t5cof: 0, x1mth2: 0, x7thm1: 0, mdot: 0, nodedot: 0, xlcof: 0, xmcof: 0, nodecf: 0,
    irez: 0, d2201: 0, d2211: 0, d3210: 0, d3222: 0, d4410: 0, d4422: 0, d5220: 0, d5232: 0, d5421: 0, d5433: 0,
    dedt: 0, del1: 0, del2: 0, del3: 0, didt: 0, dmdt: 0, dnodt: 0, domdt: 0, e3: 0, ee2: 0, peo: 0, pgho: 0, pho: 0, pinco: 0, plo: 0,
    se2: 0, se3: 0, sgh2: 0, sgh3: 0, sgh4: 0, sh2: 0, sh3: 0, si2: 0, si3: 0, sl2: 0, sl3: 0, sl4: 0, gsto: 0, xfact: 0,
    xgh2: 0, xgh3: 0, xgh4: 0, xh2: 0, xh3: 0, xi2: 0, xi3: 0, xl2: 0, xl3: 0, xl4: 0, xlamo: 0, zmol: 0, zmos: 0,
    atime: 0, xli: 0, xni: 0,
  }
}

// ---------- deep space: the Sun's and Moon's pull, and resonance ----------

type Dscom = {
  snodm: number; cnodm: number; sinim: number; cosim: number; sinomm: number; cosomm: number; day: number
  e3: number; ee2: number; em: number; emsq: number; gam: number; peo: number; pgho: number; pho: number; pinco: number; plo: number
  rtemsq: number; se2: number; se3: number; sgh2: number; sgh3: number; sgh4: number; sh2: number; sh3: number; si2: number; si3: number
  sl2: number; sl3: number; sl4: number; s1: number; s2: number; s3: number; s4: number; s5: number; s6: number; s7: number
  ss1: number; ss2: number; ss3: number; ss4: number; ss5: number; ss6: number; ss7: number
  sz1: number; sz2: number; sz3: number; sz11: number; sz12: number; sz13: number; sz21: number; sz22: number; sz23: number; sz31: number; sz32: number; sz33: number
  xgh2: number; xgh3: number; xgh4: number; xh2: number; xh3: number; xi2: number; xi3: number; xl2: number; xl3: number; xl4: number
  nm: number; z1: number; z2: number; z3: number; z11: number; z12: number; z13: number; z21: number; z22: number; z23: number; z31: number; z32: number; z33: number
  zmol: number; zmos: number
}

function dscom(epoch: number, ep: number, argpp: number, tc: number, inclp: number, nodep: number, np: number): Dscom {
  const zes = 0.01675
  const zel = 0.0549
  const c1ss = 2.9864797e-6
  const c1l = 4.7968065e-7
  const zsinis = 0.39785416
  const zcosis = 0.91744867
  const zcosgs = 0.1945905
  const zsings = -0.98088458

  const nm = np
  const em = ep
  const snodm = Math.sin(nodep)
  const cnodm = Math.cos(nodep)
  const sinomm = Math.sin(argpp)
  const cosomm = Math.cos(argpp)
  const sinim = Math.sin(inclp)
  const cosim = Math.cos(inclp)
  const emsq = em * em
  const betasq = 1.0 - emsq
  const rtemsq = Math.sqrt(betasq)

  const peo = 0.0
  const pinco = 0.0
  const plo = 0.0
  const pgho = 0.0
  const pho = 0.0
  const day = epoch + 18261.5 + tc / 1440.0
  const xnodce = fmod(4.523602 - 9.2422029e-4 * day, TWO_PI)
  const stem = Math.sin(xnodce)
  const ctem = Math.cos(xnodce)
  const zcosil = 0.91375164 - 0.03568096 * ctem
  const zsinil = Math.sqrt(1.0 - zcosil * zcosil)
  const zsinhl = (0.089683511 * stem) / zsinil
  const zcoshl = Math.sqrt(1.0 - zsinhl * zsinhl)
  const gam = 5.8351514 + 0.001944368 * day
  let zx = (0.39785416 * stem) / zsinil
  const zy = zcoshl * ctem + 0.91744867 * zsinhl * stem
  zx = Math.atan2(zx, zy)
  zx = gam + zx - xnodce
  const zcosgl = Math.cos(zx)
  const zsingl = Math.sin(zx)

  let zcosg = zcosgs
  let zsing = zsings
  let zcosi = zcosis
  let zsini = zsinis
  let zcosh = cnodm
  let zsinh = snodm
  let cc = c1ss
  const xnoi = 1.0 / nm

  let s1 = 0, s2 = 0, s3 = 0, s4 = 0, s5 = 0, s6 = 0, s7 = 0
  let ss1 = 0, ss2 = 0, ss3 = 0, ss4 = 0, ss5 = 0, ss6 = 0, ss7 = 0
  let sz1 = 0, sz2 = 0, sz3 = 0, sz11 = 0, sz12 = 0, sz13 = 0, sz21 = 0, sz22 = 0, sz23 = 0, sz31 = 0, sz32 = 0, sz33 = 0
  let z1 = 0, z2 = 0, z3 = 0, z11 = 0, z12 = 0, z13 = 0, z21 = 0, z22 = 0, z23 = 0, z31 = 0, z32 = 0, z33 = 0

  for (let lsflg = 1; lsflg <= 2; lsflg++) {
    const a1 = zcosg * zcosh + zsing * zcosi * zsinh
    const a3 = -zsing * zcosh + zcosg * zcosi * zsinh
    const a7 = -zcosg * zsinh + zsing * zcosi * zcosh
    const a8 = zsing * zsini
    const a9 = zsing * zsinh + zcosg * zcosi * zcosh
    const a10 = zcosg * zsini
    const a2 = cosim * a7 + sinim * a8
    const a4 = cosim * a9 + sinim * a10
    const a5 = -sinim * a7 + cosim * a8
    const a6 = -sinim * a9 + cosim * a10

    const x1 = a1 * cosomm + a2 * sinomm
    const x2 = a3 * cosomm + a4 * sinomm
    const x3 = -a1 * sinomm + a2 * cosomm
    const x4 = -a3 * sinomm + a4 * cosomm
    const x5 = a5 * sinomm
    const x6 = a6 * sinomm
    const x7 = a5 * cosomm
    const x8 = a6 * cosomm

    z31 = 12.0 * x1 * x1 - 3.0 * x3 * x3
    z32 = 24.0 * x1 * x2 - 6.0 * x3 * x4
    z33 = 12.0 * x2 * x2 - 3.0 * x4 * x4
    z1 = 3.0 * (a1 * a1 + a2 * a2) + z31 * emsq
    z2 = 6.0 * (a1 * a3 + a2 * a4) + z32 * emsq
    z3 = 3.0 * (a3 * a3 + a4 * a4) + z33 * emsq
    z11 = -6.0 * a1 * a5 + emsq * (-24.0 * x1 * x7 - 6.0 * x3 * x5)
    z12 = -6.0 * (a1 * a6 + a3 * a5) + emsq * (-24.0 * (x2 * x7 + x1 * x8) - 6.0 * (x3 * x6 + x4 * x5))
    z13 = -6.0 * a3 * a6 + emsq * (-24.0 * x2 * x8 - 6.0 * x4 * x6)
    z21 = 6.0 * a2 * a5 + emsq * (24.0 * x1 * x5 - 6.0 * x3 * x7)
    z22 = 6.0 * (a4 * a5 + a2 * a6) + emsq * (24.0 * (x2 * x5 + x1 * x6) - 6.0 * (x4 * x7 + x3 * x8))
    z23 = 6.0 * a4 * a6 + emsq * (24.0 * x2 * x6 - 6.0 * x4 * x8)
    z1 = z1 + z1 + betasq * z31
    z2 = z2 + z2 + betasq * z32
    z3 = z3 + z3 + betasq * z33
    s3 = cc * xnoi
    s2 = (-0.5 * s3) / rtemsq
    s4 = s3 * rtemsq
    s1 = -15.0 * em * s4
    s5 = x1 * x3 + x2 * x4
    s6 = x2 * x3 + x1 * x4
    s7 = x2 * x4 - x1 * x3

    // the first pass is the Sun's; keep it and set up the Moon's
    if (lsflg === 1) {
      ss1 = s1; ss2 = s2; ss3 = s3; ss4 = s4; ss5 = s5; ss6 = s6; ss7 = s7
      sz1 = z1; sz2 = z2; sz3 = z3; sz11 = z11; sz12 = z12; sz13 = z13; sz21 = z21; sz22 = z22; sz23 = z23; sz31 = z31; sz32 = z32; sz33 = z33
      zcosg = zcosgl
      zsing = zsingl
      zcosi = zcosil
      zsini = zsinil
      zcosh = zcoshl * cnodm + zsinhl * snodm
      zsinh = snodm * zcoshl - cnodm * zsinhl
      cc = c1l
    }
  }

  const zmol = fmod(4.7199672 + 0.2299715 * day - gam, TWO_PI)
  const zmos = fmod(6.2565837 + 0.017201977 * day, TWO_PI)

  return {
    snodm, cnodm, sinim, cosim, sinomm, cosomm, day, em, emsq, gam, peo, pgho, pho, pinco, plo, rtemsq,
    se2: 2.0 * ss1 * ss6,
    se3: 2.0 * ss1 * ss7,
    si2: 2.0 * ss2 * sz12,
    si3: 2.0 * ss2 * (sz13 - sz11),
    sl2: -2.0 * ss3 * sz2,
    sl3: -2.0 * ss3 * (sz3 - sz1),
    sl4: -2.0 * ss3 * (-21.0 - 9.0 * emsq) * zes,
    sgh2: 2.0 * ss4 * sz32,
    sgh3: 2.0 * ss4 * (sz33 - sz31),
    sgh4: -18.0 * ss4 * zes,
    sh2: -2.0 * ss2 * sz22,
    sh3: -2.0 * ss2 * (sz23 - sz21),
    ee2: 2.0 * s1 * s6,
    e3: 2.0 * s1 * s7,
    xi2: 2.0 * s2 * z12,
    xi3: 2.0 * s2 * (z13 - z11),
    xl2: -2.0 * s3 * z2,
    xl3: -2.0 * s3 * (z3 - z1),
    xl4: -2.0 * s3 * (-21.0 - 9.0 * emsq) * zel,
    xgh2: 2.0 * s4 * z32,
    xgh3: 2.0 * s4 * (z33 - z31),
    xgh4: -18.0 * s4 * zel,
    xh2: -2.0 * s2 * z22,
    xh3: -2.0 * s2 * (z23 - z21),
    s1, s2, s3, s4, s5, s6, s7, ss1, ss2, ss3, ss4, ss5, ss6, ss7,
    sz1, sz2, sz3, sz11, sz12, sz13, sz21, sz22, sz23, sz31, sz32, sz33,
    nm, z1, z2, z3, z11, z12, z13, z21, z22, z23, z31, z32, z33, zmol, zmos,
  }
}

type Periodic = { ep: number; inclp: number; nodep: number; argpp: number; mp: number }

// The Sun's and Moon's periodic terms, added to the elements at time t.
function dpper(s: Satrec, t: number, isInit: boolean, elements: Periodic): Periodic {
  const zns = 1.19459e-5
  const zes = 0.01675
  const znl = 1.5835218e-4
  const zel = 0.0549
  let { ep, inclp, nodep, argpp, mp } = elements

  let zm = isInit ? s.zmos : s.zmos + zns * t
  let zf = zm + 2.0 * zes * Math.sin(zm)
  let sinzf = Math.sin(zf)
  let f2 = 0.5 * sinzf * sinzf - 0.25
  let f3 = -0.5 * sinzf * Math.cos(zf)
  const ses = s.se2 * f2 + s.se3 * f3
  const sis = s.si2 * f2 + s.si3 * f3
  const sls = s.sl2 * f2 + s.sl3 * f3 + s.sl4 * sinzf
  const sghs = s.sgh2 * f2 + s.sgh3 * f3 + s.sgh4 * sinzf
  const shs = s.sh2 * f2 + s.sh3 * f3
  zm = isInit ? s.zmol : s.zmol + znl * t
  zf = zm + 2.0 * zel * Math.sin(zm)
  sinzf = Math.sin(zf)
  f2 = 0.5 * sinzf * sinzf - 0.25
  f3 = -0.5 * sinzf * Math.cos(zf)
  const sel = s.ee2 * f2 + s.e3 * f3
  const sil = s.xi2 * f2 + s.xi3 * f3
  const sll = s.xl2 * f2 + s.xl3 * f3 + s.xl4 * sinzf
  const sghl = s.xgh2 * f2 + s.xgh3 * f3 + s.xgh4 * sinzf
  const shll = s.xh2 * f2 + s.xh3 * f3
  let pe = ses + sel
  let pinc = sis + sil
  let pl = sls + sll
  let pgh = sghs + sghl
  let ph = shs + shll

  if (!isInit) {
    pe -= s.peo
    pinc -= s.pinco
    pl -= s.plo
    pgh -= s.pgho
    ph -= s.pho
    inclp += pinc
    ep += pe
    const sinip = Math.sin(inclp)
    const cosip = Math.cos(inclp)
    // Lyddane's modification below 0.2 rad, on the perturbed inclination
    // (the GSFC choice the revision keeps).
    if (inclp >= 0.2) {
      ph /= sinip
      pgh -= cosip * ph
      argpp += pgh
      nodep += ph
      mp += pl
    } else {
      const sinop = Math.sin(nodep)
      const cosop = Math.cos(nodep)
      let alfdp = sinip * sinop
      let betdp = sinip * cosop
      const dalf = ph * cosop + pinc * cosip * sinop
      const dbet = -ph * sinop + pinc * cosip * cosop
      alfdp += dalf
      betdp += dbet
      nodep = fmod(nodep, TWO_PI)
      let xls = mp + argpp + cosip * nodep
      const dls = pl + pgh - pinc * nodep * sinip
      xls += dls
      const xnoh = nodep
      nodep = Math.atan2(alfdp, betdp)
      if (Math.abs(xnoh - nodep) > PI) nodep = nodep < xnoh ? nodep + TWO_PI : nodep - TWO_PI
      mp += pl
      argpp = xls - mp - cosip * nodep
    }
  }
  return { ep, inclp, nodep, argpp, mp }
}

type Secular = { em: number; argpm: number; inclm: number; mm: number; nm: number; nodem: number }

function dsinit(s: Satrec, d: Dscom, t: number, tc: number, xpidot: number, eccsq: number, mean: Secular): Secular & { dndt: number } {
  const q22 = 1.7891679e-6
  const q31 = 2.1460748e-6
  const q33 = 2.2123015e-7
  const root22 = 1.7891679e-6
  const root44 = 7.3636953e-9
  const root54 = 2.1765803e-9
  const rptim = 4.37526908801129966e-3
  const root32 = 3.7393792e-7
  const root52 = 1.1428639e-7
  const znl = 1.5835218e-4
  const zns = 1.19459e-5
  let { em, argpm, inclm, mm, nm, nodem } = mean
  const { cosim, sinim, s1, s2, s3, s4, s5, ss1, ss2, ss3, ss4, ss5, sz1, sz3, sz11, sz13, sz21, sz23, sz31, sz33, z1, z3, z11, z13, z21, z23, z31, z33 } = d
  let emsq = d.emsq

  s.irez = 0
  if (nm < 0.0052359877 && nm > 0.0034906585) s.irez = 1
  if (nm >= 8.26e-3 && nm <= 9.24e-3 && em >= 0.5) s.irez = 2

  // the Sun's terms
  const ses = ss1 * zns * ss5
  const sis = ss2 * zns * (sz11 + sz13)
  const sls = -zns * ss3 * (sz1 + sz3 - 14.0 - 6.0 * emsq)
  const sghs = ss4 * zns * (sz31 + sz33 - 6.0)
  let shs = -zns * ss2 * (sz21 + sz23)
  if (inclm < 5.2359877e-2 || inclm > PI - 5.2359877e-2) shs = 0.0
  if (sinim !== 0.0) shs /= sinim
  const sgs = sghs - cosim * shs

  // the Moon's terms
  s.dedt = ses + s1 * znl * s5
  s.didt = sis + s2 * znl * (z11 + z13)
  s.dmdt = sls - znl * s3 * (z1 + z3 - 14.0 - 6.0 * emsq)
  const sghl = s4 * znl * (z31 + z33 - 6.0)
  let shll = -znl * s2 * (z21 + z23)
  if (inclm < 5.2359877e-2 || inclm > PI - 5.2359877e-2) shll = 0.0
  s.domdt = sgs + sghl
  s.dnodt = shs
  if (sinim !== 0.0) {
    s.domdt -= (cosim / sinim) * shll
    s.dnodt += shll / sinim
  }

  // resonance with the Earth's gravity
  let dndt = 0.0
  const theta = fmod(s.gsto + tc * rptim, TWO_PI)
  em += s.dedt * t
  inclm += s.didt * t
  argpm += s.domdt * t
  nodem += s.dnodt * t
  mm += s.dmdt * t

  if (s.irez !== 0) {
    const aonv = Math.pow(nm / XKE, X2O3)

    // the 12-hour resonance (Molniya orbits)
    if (s.irez === 2) {
      const cosisq = cosim * cosim
      const emo = em
      em = s.ecco
      const emsqo = emsq
      emsq = eccsq
      const eoc = em * emsq
      const g201 = -0.306 - (em - 0.64) * 0.44
      let g211: number, g310: number, g322: number, g410: number, g422: number, g520: number
      if (em <= 0.65) {
        g211 = 3.616 - 13.247 * em + 16.29 * emsq
        g310 = -19.302 + 117.39 * em - 228.419 * emsq + 156.591 * eoc
        g322 = -18.9068 + 109.7927 * em - 214.6334 * emsq + 146.5816 * eoc
        g410 = -41.122 + 242.694 * em - 471.094 * emsq + 313.953 * eoc
        g422 = -146.407 + 841.88 * em - 1629.014 * emsq + 1083.435 * eoc
        g520 = -532.114 + 3017.977 * em - 5740.032 * emsq + 3708.276 * eoc
      } else {
        g211 = -72.099 + 331.819 * em - 508.738 * emsq + 266.724 * eoc
        g310 = -346.844 + 1582.851 * em - 2415.925 * emsq + 1246.113 * eoc
        g322 = -342.585 + 1554.908 * em - 2366.899 * emsq + 1215.972 * eoc
        g410 = -1052.797 + 4758.686 * em - 7193.992 * emsq + 3651.957 * eoc
        g422 = -3581.69 + 16178.11 * em - 24462.77 * emsq + 12422.52 * eoc
        g520 = em > 0.715 ? -5149.66 + 29936.92 * em - 54087.36 * emsq + 31324.56 * eoc : 1464.74 - 4664.75 * em + 3763.64 * emsq
      }
      let g533: number, g521: number, g532: number
      if (em < 0.7) {
        g533 = -919.2277 + 4988.61 * em - 9064.77 * emsq + 5542.21 * eoc
        g521 = -822.71072 + 4568.6173 * em - 8491.4146 * emsq + 5337.524 * eoc
        g532 = -853.666 + 4690.25 * em - 8624.77 * emsq + 5341.4 * eoc
      } else {
        g533 = -37995.78 + 161616.52 * em - 229838.2 * emsq + 109377.94 * eoc
        g521 = -51752.104 + 218913.95 * em - 309468.16 * emsq + 146349.42 * eoc
        g532 = -40023.88 + 170470.89 * em - 242699.48 * emsq + 115605.82 * eoc
      }
      const sini2 = sinim * sinim
      const f220 = 0.75 * (1.0 + 2.0 * cosim + cosisq)
      const f221 = 1.5 * sini2
      const f321 = 1.875 * sinim * (1.0 - 2.0 * cosim - 3.0 * cosisq)
      const f322 = -1.875 * sinim * (1.0 + 2.0 * cosim - 3.0 * cosisq)
      const f441 = 35.0 * sini2 * f220
      const f442 = 39.375 * sini2 * sini2
      const f522 = 9.84375 * sinim * (sini2 * (1.0 - 2.0 * cosim - 5.0 * cosisq) + 0.33333333 * (-2.0 + 4.0 * cosim + 6.0 * cosisq))
      const f523 = sinim * (4.92187512 * sini2 * (-2.0 - 4.0 * cosim + 10.0 * cosisq) + 6.56250012 * (1.0 + 2.0 * cosim - 3.0 * cosisq))
      const f542 = 29.53125 * sinim * (2.0 - 8.0 * cosim + cosisq * (-12.0 + 8.0 * cosim + 10.0 * cosisq))
      const f543 = 29.53125 * sinim * (-2.0 - 8.0 * cosim + cosisq * (12.0 + 8.0 * cosim - 10.0 * cosisq))
      const xno2 = nm * nm
      const ainv2 = aonv * aonv
      let temp1 = 3.0 * xno2 * ainv2
      let temp = temp1 * root22
      s.d2201 = temp * f220 * g201
      s.d2211 = temp * f221 * g211
      temp1 *= aonv
      temp = temp1 * root32
      s.d3210 = temp * f321 * g310
      s.d3222 = temp * f322 * g322
      temp1 *= aonv
      temp = 2.0 * temp1 * root44
      s.d4410 = temp * f441 * g410
      s.d4422 = temp * f442 * g422
      temp1 *= aonv
      temp = temp1 * root52
      s.d5220 = temp * f522 * g520
      s.d5232 = temp * f523 * g532
      temp = 2.0 * temp1 * root54
      s.d5421 = temp * f542 * g521
      s.d5433 = temp * f543 * g533
      s.xlamo = fmod(s.mo + s.nodeo + s.nodeo - theta - theta, TWO_PI)
      s.xfact = s.mdot + s.dmdt + 2.0 * (s.nodedot + s.dnodt - rptim) - s.noUnkozai
      em = emo
      emsq = emsqo
    }

    // the one-day resonance (geosynchronous orbits)
    if (s.irez === 1) {
      const g200 = 1.0 + emsq * (-2.5 + 0.8125 * emsq)
      const g310 = 1.0 + 2.0 * emsq
      const g300 = 1.0 + emsq * (-6.0 + 6.60937 * emsq)
      const f220 = 0.75 * (1.0 + cosim) * (1.0 + cosim)
      const f311 = 0.9375 * sinim * sinim * (1.0 + 3.0 * cosim) - 0.75 * (1.0 + cosim)
      let f330 = 1.0 + cosim
      f330 = 1.875 * f330 * f330 * f330
      s.del1 = 3.0 * nm * nm * aonv * aonv
      s.del2 = 2.0 * s.del1 * f220 * g200 * q22
      s.del3 = 3.0 * s.del1 * f330 * g300 * q33 * aonv
      s.del1 = s.del1 * f311 * g310 * q31 * aonv
      s.xlamo = fmod(s.mo + s.nodeo + s.argpo - theta, TWO_PI)
      s.xfact = s.mdot + xpidot - rptim + s.dmdt + s.domdt + s.dnodt - s.noUnkozai
    }

    // the integrator starts at epoch
    s.xli = s.xlamo
    s.xni = s.noUnkozai
    s.atime = 0.0
    nm = s.noUnkozai + dndt
  }
  return { em, argpm, inclm, mm, nm, nodem, dndt }
}

// The secular effects and resonance at time t, by Euler-Maclaurin steps of
// half a day from the last time asked for (or from epoch).
function dspace(s: Satrec, t: number, tc: number, mean: Secular): Secular {
  const fasx2 = 0.13130908
  const fasx4 = 2.8843198
  const fasx6 = 0.37448087
  const g22 = 5.7686396
  const g32 = 0.95240898
  const g44 = 1.8014998
  const g52 = 1.050833
  const g54 = 4.4108898
  const rptim = 4.37526908801129966e-3
  const stepp = 720.0
  const stepn = -720.0
  const step2 = 259200.0
  let { em, argpm, inclm, mm, nm, nodem } = mean

  let dndt = 0.0
  const theta = fmod(s.gsto + tc * rptim, TWO_PI)
  em += s.dedt * t
  inclm += s.didt * t
  argpm += s.domdt * t
  nodem += s.dnodt * t
  mm += s.dmdt * t

  let ft = 0.0
  if (s.irez !== 0) {
    if (s.atime === 0.0 || t * s.atime <= 0.0 || Math.abs(t) < Math.abs(s.atime)) {
      s.atime = 0.0
      s.xni = s.noUnkozai
      s.xli = s.xlamo
    }
    const delt = t > 0.0 ? stepp : stepn
    let xndt = 0
    let xldot = 0
    let xnddt = 0
    for (;;) {
      if (s.irez !== 2) {
        xndt = s.del1 * Math.sin(s.xli - fasx2) + s.del2 * Math.sin(2.0 * (s.xli - fasx4)) + s.del3 * Math.sin(3.0 * (s.xli - fasx6))
        xldot = s.xni + s.xfact
        xnddt = s.del1 * Math.cos(s.xli - fasx2) + 2.0 * s.del2 * Math.cos(2.0 * (s.xli - fasx4)) + 3.0 * s.del3 * Math.cos(3.0 * (s.xli - fasx6))
        xnddt *= xldot
      } else {
        const xomi = s.argpo + s.argpdot * s.atime
        const x2omi = xomi + xomi
        const x2li = s.xli + s.xli
        xndt =
          s.d2201 * Math.sin(x2omi + s.xli - g22) + s.d2211 * Math.sin(s.xli - g22) + s.d3210 * Math.sin(xomi + s.xli - g32) + s.d3222 * Math.sin(-xomi + s.xli - g32) +
          s.d4410 * Math.sin(x2omi + x2li - g44) + s.d4422 * Math.sin(x2li - g44) + s.d5220 * Math.sin(xomi + s.xli - g52) + s.d5232 * Math.sin(-xomi + s.xli - g52) +
          s.d5421 * Math.sin(xomi + x2li - g54) + s.d5433 * Math.sin(-xomi + x2li - g54)
        xldot = s.xni + s.xfact
        xnddt =
          s.d2201 * Math.cos(x2omi + s.xli - g22) + s.d2211 * Math.cos(s.xli - g22) + s.d3210 * Math.cos(xomi + s.xli - g32) + s.d3222 * Math.cos(-xomi + s.xli - g32) +
          s.d5220 * Math.cos(xomi + s.xli - g52) + s.d5232 * Math.cos(-xomi + s.xli - g52) +
          2.0 * (s.d4410 * Math.cos(x2omi + x2li - g44) + s.d4422 * Math.cos(x2li - g44) + s.d5421 * Math.cos(xomi + x2li - g54) + s.d5433 * Math.cos(-xomi + x2li - g54))
        xnddt *= xldot
      }
      if (Math.abs(t - s.atime) < stepp) {
        ft = t - s.atime
        break
      }
      s.xli = s.xli + xldot * delt + xndt * step2
      s.xni = s.xni + xndt * delt + xnddt * step2
      s.atime += delt
    }
    nm = s.xni + xndt * ft + xnddt * ft * ft * 0.5
    const xl = s.xli + xldot * ft + xndt * ft * ft * 0.5
    mm = s.irez !== 1 ? xl - 2.0 * nodem + 2.0 * theta : xl - nodem - argpm + theta
    dndt = nm - s.noUnkozai
    nm = s.noUnkozai + dndt
  }
  return { em, argpm, inclm, mm, nm, nodem }
}

// ---------- initialization ----------

// A propagator for one element set.
export function sgp4init(elements: MeanElements): Satrec {
  const s = blank(elements.id)
  const temp4 = 1.5e-12
  s.jdEpoch = julianDate(elements.epochMs)
  s.epochDays = s.jdEpoch - 2433281.5
  s.bstar = elements.bstar
  s.ecco = elements.eccentricity
  s.argpo = elements.argPerigee * DEG
  s.inclo = elements.inclination * DEG
  s.mo = elements.meanAnomaly * DEG
  s.noKozai = (elements.meanMotion * TWO_PI) / 1440.0
  s.nodeo = elements.raan * DEG

  const ss = 78.0 / EARTH_RADIUS_KM + 1.0
  const qzms2ttemp = (120.0 - 78.0) / EARTH_RADIUS_KM
  const qzms2t = qzms2ttemp * qzms2ttemp * qzms2ttemp * qzms2ttemp

  // initl: un-Kozai the mean motion and the quantities at epoch
  const eccsq = s.ecco * s.ecco
  const omeosq = 1.0 - eccsq
  const rteosq = Math.sqrt(omeosq)
  const cosio = Math.cos(s.inclo)
  const cosio2 = cosio * cosio
  const ak = Math.pow(XKE / s.noKozai, X2O3)
  const d1 = (0.75 * J2 * (3.0 * cosio2 - 1.0)) / (rteosq * omeosq)
  let del = d1 / (ak * ak)
  const adel = ak * (1.0 - del * del - del * (1.0 / 3.0 + (134.0 * del * del) / 81.0))
  del = d1 / (adel * adel)
  s.noUnkozai = s.noKozai / (1.0 + del)
  const ao = Math.pow(XKE / s.noUnkozai, X2O3)
  const sinio = Math.sin(s.inclo)
  const po = ao * omeosq
  const con42 = 1.0 - 5.0 * cosio2
  s.con41 = -con42 - cosio2 - cosio2
  const posq = po * po
  const rp = ao * (1.0 - s.ecco)
  s.gsto = gstime(s.epochDays + 2433281.5)

  if (omeosq >= 0.0 || s.noUnkozai >= 0.0) {
    s.isimp = rp < 220.0 / EARTH_RADIUS_KM + 1.0
    let sfour = ss
    let qzms24 = qzms2t
    const perige = (rp - 1.0) * EARTH_RADIUS_KM
    // below 156 km of perigee the atmosphere's s and q0 change
    if (perige < 156.0) {
      sfour = perige < 98.0 ? 20.0 : perige - 78.0
      const qzms24temp = (120.0 - sfour) / EARTH_RADIUS_KM
      qzms24 = qzms24temp * qzms24temp * qzms24temp * qzms24temp
      sfour = sfour / EARTH_RADIUS_KM + 1.0
    }
    const pinvsq = 1.0 / posq
    const tsi = 1.0 / (ao - sfour)
    s.eta = ao * s.ecco * tsi
    const etasq = s.eta * s.eta
    const eeta = s.ecco * s.eta
    const psisq = Math.abs(1.0 - etasq)
    const coef = qzms24 * Math.pow(tsi, 4.0)
    const coef1 = coef / Math.pow(psisq, 3.5)
    const cc2 = coef1 * s.noUnkozai * (ao * (1.0 + 1.5 * etasq + eeta * (4.0 + etasq)) + ((0.375 * J2 * tsi) / psisq) * s.con41 * (8.0 + 3.0 * etasq * (8.0 + etasq)))
    s.cc1 = s.bstar * cc2
    let cc3 = 0.0
    if (s.ecco > 1.0e-4) cc3 = (-2.0 * coef * tsi * J3OJ2 * s.noUnkozai * sinio) / s.ecco
    s.x1mth2 = 1.0 - cosio2
    s.cc4 =
      2.0 * s.noUnkozai * coef1 * ao * omeosq *
      (s.eta * (2.0 + 0.5 * etasq) + s.ecco * (0.5 + 2.0 * etasq) - ((J2 * tsi) / (ao * psisq)) * (-3.0 * s.con41 * (1.0 - 2.0 * eeta + etasq * (1.5 - 0.5 * eeta)) + 0.75 * s.x1mth2 * (2.0 * etasq - eeta * (1.0 + etasq)) * Math.cos(2.0 * s.argpo)))
    s.cc5 = 2.0 * coef1 * ao * omeosq * (1.0 + 2.75 * (etasq + eeta) + eeta * etasq)
    const cosio4 = cosio2 * cosio2
    const temp1 = 1.5 * J2 * pinvsq * s.noUnkozai
    const temp2 = 0.5 * temp1 * J2 * pinvsq
    const temp3 = -0.46875 * J4 * pinvsq * pinvsq * s.noUnkozai
    s.mdot = s.noUnkozai + 0.5 * temp1 * rteosq * s.con41 + 0.0625 * temp2 * rteosq * (13.0 - 78.0 * cosio2 + 137.0 * cosio4)
    s.argpdot = -0.5 * temp1 * con42 + 0.0625 * temp2 * (7.0 - 114.0 * cosio2 + 395.0 * cosio4) + temp3 * (3.0 - 36.0 * cosio2 + 49.0 * cosio4)
    const xhdot1 = -temp1 * cosio
    s.nodedot = xhdot1 + (0.5 * temp2 * (4.0 - 19.0 * cosio2) + 2.0 * temp3 * (3.0 - 7.0 * cosio2)) * cosio
    const xpidot = s.argpdot + s.nodedot
    s.omgcof = s.bstar * cc3 * Math.cos(s.argpo)
    s.xmcof = 0.0
    if (s.ecco > 1.0e-4) s.xmcof = (-X2O3 * coef * s.bstar) / eeta
    s.nodecf = 3.5 * omeosq * xhdot1 * s.cc1
    s.t2cof = 1.5 * s.cc1
    s.xlcof = Math.abs(cosio + 1.0) > 1.5e-12 ? (-0.25 * J3OJ2 * sinio * (3.0 + 5.0 * cosio)) / (1.0 + cosio) : (-0.25 * J3OJ2 * sinio * (3.0 + 5.0 * cosio)) / temp4
    s.aycof = -0.5 * J3OJ2 * sinio
    const delmotemp = 1.0 + s.eta * Math.cos(s.mo)
    s.delmo = delmotemp * delmotemp * delmotemp
    s.sinmao = Math.sin(s.mo)
    s.x7thm1 = 7.0 * cosio2 - 1.0

    // deep space: a period of 225 minutes or more
    if (TWO_PI / s.noUnkozai >= 225.0) {
      s.isDeep = true
      s.isimp = true
      const tc = 0.0
      const inclm = s.inclo
      const d = dscom(s.epochDays, s.ecco, s.argpo, tc, s.inclo, s.nodeo, s.noUnkozai)
      s.e3 = d.e3; s.ee2 = d.ee2; s.peo = d.peo; s.pgho = d.pgho; s.pho = d.pho; s.pinco = d.pinco; s.plo = d.plo
      s.se2 = d.se2; s.se3 = d.se3; s.sgh2 = d.sgh2; s.sgh3 = d.sgh3; s.sgh4 = d.sgh4; s.sh2 = d.sh2; s.sh3 = d.sh3
      s.si2 = d.si2; s.si3 = d.si3; s.sl2 = d.sl2; s.sl3 = d.sl3; s.sl4 = d.sl4
      s.xgh2 = d.xgh2; s.xgh3 = d.xgh3; s.xgh4 = d.xgh4; s.xh2 = d.xh2; s.xh3 = d.xh3; s.xi2 = d.xi2; s.xi3 = d.xi3
      s.xl2 = d.xl2; s.xl3 = d.xl3; s.xl4 = d.xl4; s.zmol = d.zmol; s.zmos = d.zmos
      // the initial call sets nothing the propagation keeps, as in the
      // published code, but is made for its order of operations
      dpper(s, 0, true, { ep: s.ecco, inclp: s.inclo, nodep: s.nodeo, argpp: s.argpo, mp: s.mo })
      dsinit(s, d, 0, tc, xpidot, eccsq, { em: d.em, argpm: 0.0, inclm, mm: 0.0, nm: d.nm, nodem: 0.0 })
    }

    if (!s.isimp) {
      const cc1sq = s.cc1 * s.cc1
      s.d2 = 4.0 * ao * tsi * cc1sq
      const temp = (s.d2 * tsi * s.cc1) / 3.0
      s.d3 = (17.0 * ao + sfour) * temp
      s.d4 = 0.5 * temp * ao * tsi * (221.0 * ao + 31.0 * sfour) * s.cc1
      s.t3cof = s.d2 + 2.0 * cc1sq
      s.t4cof = 0.25 * (3.0 * s.d3 + s.cc1 * (12.0 * s.d2 + 10.0 * cc1sq))
      s.t5cof = 0.2 * (3.0 * s.d4 + 12.0 * s.cc1 * s.d3 + 6.0 * s.d2 * s.d2 + 15.0 * cc1sq * (2.0 * s.d2 + cc1sq))
    }
  }
  sgp4(s, 0.0)
  return s
}

// ---------- propagation ----------

// The position and velocity `tsince` minutes from epoch, in TEME, or
// undefined when the elements no longer describe an orbit (decayed, or
// eccentricity out of range); `error` then says which, as the report numbers it.
export function sgp4(s: Satrec, tsince: number): State | undefined {
  const temp4 = 1.5e-12
  const t = tsince
  s.error = 0

  const xmdf = s.mo + s.mdot * t
  const argpdf = s.argpo + s.argpdot * t
  const nodedf = s.nodeo + s.nodedot * t
  let argpm = argpdf
  let mm = xmdf
  const t2 = t * t
  let nodem = nodedf + s.nodecf * t2
  let tempa = 1.0 - s.cc1 * t
  let tempe = s.bstar * s.cc4 * t
  let templ = s.t2cof * t2

  if (!s.isimp) {
    const delomg = s.omgcof * t
    const delmtemp = 1.0 + s.eta * Math.cos(xmdf)
    const delm = s.xmcof * (delmtemp * delmtemp * delmtemp - s.delmo)
    const temp = delomg + delm
    mm = xmdf + temp
    argpm = argpdf - temp
    const t3 = t2 * t
    const t4 = t3 * t
    tempa = tempa - s.d2 * t2 - s.d3 * t3 - s.d4 * t4
    tempe += s.bstar * s.cc5 * (Math.sin(mm) - s.sinmao)
    templ = templ + s.t3cof * t3 + t4 * (s.t4cof + t * s.t5cof)
  }

  let nm = s.noUnkozai
  let em = s.ecco
  let inclm = s.inclo
  if (s.isDeep) {
    const updated = dspace(s, t, t, { em, argpm, inclm, mm, nm, nodem })
    ;({ em, argpm, inclm, mm, nm, nodem } = updated)
  }

  if (nm <= 0.0) {
    s.error = 2
    return undefined
  }
  const am = Math.pow(XKE / nm, X2O3) * tempa * tempa
  nm = XKE / Math.pow(am, 1.5)
  em -= tempe
  if (em >= 1.0 || em < -0.001) {
    s.error = 1
    return undefined
  }
  if (em < 1.0e-6) em = 1.0e-6
  mm += s.noUnkozai * templ
  let xlm = mm + argpm + nodem
  nodem = fmod(nodem, TWO_PI)
  argpm = fmod(argpm, TWO_PI)
  xlm = fmod(xlm, TWO_PI)
  mm = fmod(xlm - argpm - nodem, TWO_PI)

  const sinim = Math.sin(inclm)
  const cosim = Math.cos(inclm)

  // the Sun's and Moon's periodics
  let ep = em
  let xincp = inclm
  let argpp = argpm
  let nodep = nodem
  let mp = mm
  let sinip = sinim
  let cosip = cosim
  if (s.isDeep) {
    ;({ ep, inclp: xincp, nodep, argpp, mp } = dpper(s, t, false, { ep, inclp: xincp, nodep, argpp, mp }))
    if (xincp < 0.0) {
      xincp = -xincp
      nodep += PI
      argpp -= PI
    }
    if (ep < 0.0 || ep > 1.0) {
      s.error = 3
      return undefined
    }
  }

  // long period periodics
  if (s.isDeep) {
    sinip = Math.sin(xincp)
    cosip = Math.cos(xincp)
    s.aycof = -0.5 * J3OJ2 * sinip
    s.xlcof = Math.abs(cosip + 1.0) > 1.5e-12 ? (-0.25 * J3OJ2 * sinip * (3.0 + 5.0 * cosip)) / (1.0 + cosip) : (-0.25 * J3OJ2 * sinip * (3.0 + 5.0 * cosip)) / temp4
  }
  const axnl = ep * Math.cos(argpp)
  let temp = 1.0 / (am * (1.0 - ep * ep))
  const aynl = ep * Math.sin(argpp) + temp * s.aycof
  const xl = mp + argpp + nodep + temp * s.xlcof * axnl

  // Kepler's equation
  const u = fmod(xl - nodep, TWO_PI)
  let eo1 = u
  let tem5 = 9999.9
  let sineo1 = 0
  let coseo1 = 0
  for (let ktr = 1; Math.abs(tem5) >= 1.0e-12 && ktr <= 10; ktr++) {
    sineo1 = Math.sin(eo1)
    coseo1 = Math.cos(eo1)
    tem5 = 1.0 - coseo1 * axnl - sineo1 * aynl
    tem5 = (u - aynl * coseo1 + axnl * sineo1 - eo1) / tem5
    if (Math.abs(tem5) >= 0.95) tem5 = tem5 > 0.0 ? 0.95 : -0.95
    eo1 += tem5
  }

  // short period periodics
  const ecose = axnl * coseo1 + aynl * sineo1
  const esine = axnl * sineo1 - aynl * coseo1
  const el2 = axnl * axnl + aynl * aynl
  const pl = am * (1.0 - el2)
  if (pl < 0.0) {
    s.error = 4
    return undefined
  }
  const rl = am * (1.0 - ecose)
  const rdotl = (Math.sqrt(am) * esine) / rl
  const rvdotl = Math.sqrt(pl) / rl
  const betal = Math.sqrt(1.0 - el2)
  temp = esine / (1.0 + betal)
  const sinu = (am / rl) * (sineo1 - aynl - axnl * temp)
  const cosu = (am / rl) * (coseo1 - axnl + aynl * temp)
  let su = Math.atan2(sinu, cosu)
  const sin2u = (cosu + cosu) * sinu
  const cos2u = 1.0 - 2.0 * sinu * sinu
  temp = 1.0 / pl
  const temp1 = 0.5 * J2 * temp
  const temp2 = temp1 * temp

  if (s.isDeep) {
    const cosisq = cosip * cosip
    s.con41 = 3.0 * cosisq - 1.0
    s.x1mth2 = 1.0 - cosisq
    s.x7thm1 = 7.0 * cosisq - 1.0
  }
  const mrt = rl * (1.0 - 1.5 * temp2 * betal * s.con41) + 0.5 * temp1 * s.x1mth2 * cos2u
  su -= 0.25 * temp2 * s.x7thm1 * sin2u
  const xnode = nodep + 1.5 * temp2 * cosip * sin2u
  const xinc = xincp + 1.5 * temp2 * cosip * sinip * cos2u
  const mvt = rdotl - (nm * temp1 * s.x1mth2 * sin2u) / XKE
  const rvdot = rvdotl + (nm * temp1 * (s.x1mth2 * cos2u + 1.5 * s.con41)) / XKE

  const sinsu = Math.sin(su)
  const cossu = Math.cos(su)
  const snod = Math.sin(xnode)
  const cnod = Math.cos(xnode)
  const sini = Math.sin(xinc)
  const cosi = Math.cos(xinc)
  const xmx = -snod * cosi
  const xmy = cnod * cosi
  const ux = xmx * sinsu + cnod * cossu
  const uy = xmy * sinsu + snod * cossu
  const uz = sini * sinsu
  const vx = xmx * cossu - cnod * sinsu
  const vy = xmy * cossu - snod * sinsu
  const vz = sini * cossu

  // decayed: below the Earth's surface
  if (mrt < 1.0) {
    s.error = 6
    return undefined
  }
  return {
    r: [mrt * ux * EARTH_RADIUS_KM, mrt * uy * EARTH_RADIUS_KM, mrt * uz * EARTH_RADIUS_KM],
    v: [(mvt * ux + rvdot * vx) * VKM_PER_SEC, (mvt * uy + rvdot * vy) * VKM_PER_SEC, (mvt * uz + rvdot * vz) * VKM_PER_SEC],
  }
}

// The position at a moment, ms since 1970.
export const propagateAt = (s: Satrec, ms: number): State | undefined => sgp4(s, (julianDate(ms) - s.jdEpoch) * 1440)

// ---------- element sets ----------

// A two-line element set's mean elements, read by column as the format fixes
// them (the drag term and its exponent with an implied decimal point).
export function elementsOfTle(line1: string, line2: string): MeanElements {
  const field = (line: string, from: number, to: number) => line.slice(from, to).trim()
  const implied = (text: string) => {
    const compact = text.replace(/\s+/g, "")
    const found = /^([+-]?)(\d+)([+-]\d+)$/.exec(compact)
    return found === null ? 0 : Number(`${found[1]}0.${found[2]}e${found[3]}`)
  }
  const year2 = Number(field(line1, 18, 20))
  const year = year2 < 57 ? 2000 + year2 : 1900 + year2
  const day = Number(field(line1, 20, 32))
  return {
    id: Number(field(line1, 2, 7)),
    epochMs: Date.UTC(year, 0, 1) + (day - 1) * 86400000,
    meanMotion: Number(field(line2, 52, 63)),
    eccentricity: Number(`0.${field(line2, 26, 33)}`),
    inclination: Number(field(line2, 8, 16)),
    raan: Number(field(line2, 17, 25)),
    argPerigee: Number(field(line2, 34, 42)),
    meanAnomaly: Number(field(line2, 43, 51)),
    bstar: implied(line1.slice(53, 61)),
  }
}
