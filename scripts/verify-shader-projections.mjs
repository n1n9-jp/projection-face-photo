#!/usr/bin/env node
/**
 * WebGL シェーダの逆投影（js/webgl-image-renderer.js のフラグメントシェーダ）と
 * D3 の projection.invert を突き合わせるスクリプト。
 *
 * 準備（初回のみ。サイト本体はビルド不要のまま）:
 *   npm install            # devDependencies の d3-geo / d3-geo-projection を入れる
 * 実行:
 *   node scripts/verify-shader-projections.mjs   （npm run verify:shader でも可）
 *
 * - D3 側は js/projections.js の ProjectionManager をそのまま読み込み、
 *   create() / configureProjection()（scale・rotate・translate）でアプリと同じ設定にする。
 * - シェーダ側は GLSL の逆投影式と回転を下の「シェーダの写し」に JS で写している。
 *   シェーダを変更したら、この写しも同じように変更すること。
 *   回転行列は ProjectionManager.getRotationMatrix()（シェーダへ渡す uniform と同じ値）を使う。
 * - 判定: 両者がともに有効な点で、画像上でサンプルされる位置の単位球面上の角距離が 0.01° 以内。
 *   有効・無効（範囲外）の判定が一致すること。不一致があれば終了コード 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as d3Geo from 'd3-geo';
import * as d3GeoProjection from 'd3-geo-projection';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const d3 = { ...d3Geo, ...d3GeoProjection };

// js/projections.js をブラウザと同じくグローバル script として評価する
const context = vm.createContext({ d3, Float32Array, Map, Math, Object, Error });
vm.runInContext(
    fs.readFileSync(path.join(rootDir, 'js/projections.js'), 'utf8') +
        '\nthis.ProjectionManager = ProjectionManager;',
    context
);
const { ProjectionManager } = context;

// ---------------------------------------------------------------------------
// シェーダの写し（js/webgl-image-renderer.js の getFragmentShaderSource と対応）
// ---------------------------------------------------------------------------
const PI = Math.PI;
const HALF_PI = PI / 2;
const DEG = 180 / PI;
const INVALID = [1e9, 1e9];
const asinSafe = (x) => Math.asin(Math.min(1, Math.max(-1, x)));

function makeShader({ scale, canvasWidth, canvasHeight, rotationMatrix }) {
    const toPlane = ([u, v]) => [
        (u - 0.5) * canvasWidth / Math.max(scale, 0.0001),
        (v - 0.5) * canvasHeight / Math.max(scale, 0.0001)
    ];

    const inverseMercator = (uv) => {
        const [x, y] = toPlane(uv);
        return [x * DEG, (2 * Math.atan(Math.exp(y)) - HALF_PI) * DEG];
    };

    const inverseStereographic = (uv) => {
        const [x, y] = toPlane(uv);
        const rho = Math.hypot(x, y);
        if (rho < 1e-6) return [0, 0];
        const c = 2 * Math.atan(rho);
        if (c > HALF_PI + 1e-6) return INVALID; // clipAngle(90)
        const sinc = Math.sin(c);
        const cosc = Math.cos(c);
        return [Math.atan2(x * sinc, rho * cosc) * DEG, asinSafe(y * sinc / rho) * DEG];
    };

    const inverseEqualEarth = (uv) => {
        const [x, y] = toPlane(uv);
        const A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796;
        const M = 0.8660254037844386;
        let l = y;
        let l2 = l * l;
        let l6 = l2 * l2 * l2;
        for (let i = 0; i < 12; i++) {
            const fy = l * (A1 + A2 * l2 + l6 * (A3 + A4 * l2)) - y;
            const fpy = A1 + 3 * A2 * l2 + l6 * (7 * A3 + 9 * A4 * l2);
            const delta = fy / fpy;
            l -= delta;
            l2 = l * l;
            l6 = l2 * l2 * l2;
            if (Math.abs(delta) < 1e-12) break;
        }
        const cosL = Math.cos(l);
        const sinOverM = Math.sin(l) / M;
        if (Math.abs(cosL) < 1e-8 || Math.abs(sinOverM) > 1 + 1e-4) return INVALID;
        const lon = (M * x * (A1 + 3 * A2 * l2 + l6 * (7 * A3 + 9 * A4 * l2)) / cosL) * DEG;
        return [lon, asinSafe(sinOverM) * DEG];
    };

    const inverseMollweide = (uv) => {
        const [x, y] = toPlane(uv);
        const s = y / Math.SQRT2;
        if (Math.abs(s) > 1) return INVALID;
        const theta = Math.asin(s);
        const lon = (PI * x) / (2 * Math.SQRT2 * Math.cos(theta)) * DEG;
        const lat = asinSafe((2 * theta + Math.sin(2 * theta)) / PI) * DEG;
        return [lon, lat];
    };

    const inverseAzimuthalEquidistant = (uv) => {
        const [x, y] = toPlane(uv);
        const rho = Math.hypot(x, y);
        if (rho > PI) return INVALID;
        const c = rho;
        const cosc = Math.cos(c);
        const sinc = rho < 1e-6 ? 1 : Math.sin(c) / rho;
        return [Math.atan2(x * Math.sin(c), rho * cosc) * DEG, asinSafe(y * sinc) * DEG];
    };

    const inverseOrthographic = (uv) => {
        const [x, y] = toPlane(uv);
        const r2 = x * x + y * y;
        if (r2 > 1) return INVALID;
        const z = Math.sqrt(Math.max(0, 1 - r2));
        return [Math.atan2(x, z) * DEG, asinSafe(y) * DEG];
    };

    const inverseGnomonic = (uv) => {
        const [x, y] = toPlane(uv);
        const rho = Math.hypot(x, y);
        const c = Math.atan(rho);
        if (c > PI / 3 + 1e-6) return INVALID; // clipAngle(60)
        const sinc = rho < 1e-6 ? 1 : Math.sin(c) / rho;
        const cosc = Math.cos(c);
        return [Math.atan2(x * Math.sin(c), rho * cosc) * DEG, asinSafe(y * sinc) * DEG];
    };

    const inverseNaturalEarth = (uv) => {
        const [x, y] = toPlane(uv);
        let phi = y;
        for (let i = 0; i < 25; i++) {
            const phi2 = phi * phi;
            const phi4 = phi2 * phi2;
            const f = phi * (1.007226 + phi2 * (0.015085 + phi4 * (-0.044475 + 0.028874 * phi2 - 0.005916 * phi4))) - y;
            const fprime = 1.007226 + phi2 * (0.015085 * 3 + phi4 * (-0.044475 * 7 + 0.028874 * 9 * phi2 - 0.005916 * 11 * phi4));
            const delta = f / fprime;
            phi -= delta;
            if (Math.abs(delta) <= 1e-6) break;
        }
        const phi2 = phi * phi;
        const phi4 = phi2 * phi2;
        const residual = phi * (1.007226 + phi2 * (0.015085 + phi4 * (-0.044475 + 0.028874 * phi2 - 0.005916 * phi4))) - y;
        if (Math.abs(residual) > 1e-5) return INVALID;
        const denom = 0.8707 + phi2 * (-0.131979 + phi2 * (-0.013791 + phi2 * phi2 * phi2 * (0.003971 - 0.001529 * phi2)));
        if (Math.abs(denom) < 1e-8 || Math.abs(phi) > HALF_PI + 1e-6) return INVALID;
        return [(x / denom) * DEG, phi * DEG];
    };

    const inverses = [
        inverseMercator,
        inverseStereographic,
        inverseEqualEarth,
        inverseMollweide,
        inverseAzimuthalEquidistant,
        inverseOrthographic,
        inverseGnomonic,
        inverseNaturalEarth
    ];

    // 経度 ±180° / 緯度 ±90° を超える生座標は地図の外
    const withinDomain = (lonLat) =>
        Math.abs(lonLat[0]) <= 180 + 1e-4 && Math.abs(lonLat[1]) <= 90 + 1e-4 ? lonLat : INVALID;

    const getInverseProjection = (type, uv) => withinDomain((inverses[type] || inverseMercator)(uv));

    const m = rotationMatrix; // uniformMatrix3fv(transpose=false): 列優先
    const applyRotation = ([lon, lat]) => {
        const l = lon / DEG, p = lat / DEG;
        const v = [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
        const r = [
            m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
            m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
            m[2] * v[0] + m[5] * v[1] + m[8] * v[2]
        ];
        return [Math.atan2(r[1], r[0]) * DEG, asinSafe(r[2]) * DEG];
    };

    const lonLatToTexture = ([lon, lat]) => [lon / 360 + 0.5, 0.5 + lat / 180];

    // gl_FragCoord（左下原点）から、サンプルするテクスチャ座標を返す。無効なら null。
    return function sample(fragX, fragY, type) {
        const uv = [fragX / canvasWidth, fragY / canvasHeight];
        const lonLat = getInverseProjection(type, uv);
        if (!(Math.abs(lonLat[0]) <= 500)) return null;
        const tex = lonLatToTexture(applyRotation(lonLat));
        if (!(tex[0] >= 0 && tex[0] <= 1 && tex[1] >= 0 && tex[1] <= 1)) return null;
        return tex;
    };
}

// テクスチャは UNPACK_FLIP_Y_WEBGL で読み込むので、v=1 が画像の上端（北緯90°）
const textureToImageLonLat = ([u, v]) => [(u - 0.5) * 360, (v - 0.5) * 180];
// ---------------------------------------------------------------------------

// D3 側: invert の結果が地図の内側（往復で元の点に戻り、clipAngle の内側）なら [lon, lat]、外なら null
function d3Sample(projection, sx, sy) {
    const p = projection.invert([sx, sy]);
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    if (Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90) return null;
    const back = projection(p);
    if (!back || Math.hypot(back[0] - sx, back[1] - sy) > 0.01) return null;
    const clip = projection.clipAngle(); // クリップなしのとき D3 は 0 を返す
    if (clip) {
        const raw = d3.geoRotation(projection.rotate())(p);
        if (d3.geoDistance(raw, [0, 0]) > clip / DEG + 1e-6) return null;
    }
    return p;
}

const ROTATIONS = [[0, 0], [30, 0], [0, 20], [-45, 30]];
const SCALES = [100, 150, 300];
const WIDTH = 800;
const HEIGHT = 600;
const STEP = 20;
const TOLERANCE_DEG = 0.01;

const manager = new ProjectionManager();
const projectionKeys = manager.getAvailableProjections();
let totalMismatches = 0;

console.log(`canvas ${WIDTH}x${HEIGHT}, step ${STEP}px, scales ${SCALES.join('/')}, rotations ${ROTATIONS.map((r) => `[${r}]`).join(' ')}`);
console.log('projection              compared  mismatches  maxError(deg)');

for (const { key, webglIndex } of projectionKeys) {
    let compared = 0;
    let mismatches = 0;
    let maxError = 0;
    const examples = [];

    for (const scale of SCALES) {
        for (const rotation of ROTATIONS) {
            manager.setScale(scale);
            manager.setRotation(rotation[0], rotation[1]);
            const projection = manager.configureProjection(manager.getProjection(key), WIDTH, HEIGHT);
            const shaderSample = makeShader({
                scale,
                canvasWidth: WIDTH,
                canvasHeight: HEIGHT,
                rotationMatrix: manager.getRotationMatrix()
            });

            for (let y = 0; y < HEIGHT; y += STEP) {
                for (let x = 0; x < WIDTH; x += STEP) {
                    const sx = x + 0.5;
                    const sy = y + 0.5;
                    const expected = d3Sample(projection, sx, sy);
                    const tex = shaderSample(sx, HEIGHT - sy, webglIndex);
                    const actual = tex ? textureToImageLonLat(tex) : null;
                    compared++;

                    let bad = false;
                    let error = 0;
                    if (!expected !== !actual) {
                        bad = true;
                    } else if (expected) {
                        error = d3.geoDistance(expected, actual) * DEG;
                        maxError = Math.max(maxError, error);
                        bad = error > TOLERANCE_DEG;
                    }
                    if (bad) {
                        mismatches++;
                        if (examples.length < 3) {
                            const fmt = (v) => (v ? `[${v[0].toFixed(3)}, ${v[1].toFixed(3)}]` : 'outside');
                            examples.push(`scale=${scale} rotate=[${rotation}] px=(${sx},${sy}) d3=${fmt(expected)} shader=${fmt(actual)}`);
                        }
                    }
                }
            }
        }
    }

    totalMismatches += mismatches;
    console.log(`${key.padEnd(22)} ${String(compared).padStart(9)} ${String(mismatches).padStart(11)}  ${maxError.toExponential(3)}`);
    examples.forEach((line) => console.log(`    e.g. ${line}`));
}

console.log(totalMismatches === 0 ? 'OK: all projections match D3.' : `NG: ${totalMismatches} mismatches.`);
process.exit(totalMismatches === 0 ? 0 : 1);
