/**
 * Owner note 2026-12-09 ("the model shakes during the auto-rotation"): the idle turntable turns so
 * slowly (a fraction of a pixel per frame) that thin edges (window frames, the crown) step between
 * pixels and flicker. While the turntable is the only motion on screen, each drawn frame is blended
 * with the previous result (`out = w · frame + (1 − w) · history`), which settles the flicker the
 * way a supersampled image would, for one full-screen pass. Any other motion (a drag, a flight, the
 * ease-back) draws plain frames and drops the history, so nothing trails.
 *
 * The blend runs on the drawn canvas (premultiplied RGBA, after tone mapping), after the scene or
 * the composer has drawn to it, so it is the same for every tier. The frame is copied out, mixed with
 * the history in a shader and written back in place (`NoBlending`), then copied as the next history.
 *
 * V-L3D-2 (M-281): in 8 bits `h + w · (c − h)` stops moving within about 2 levels of `c` (with
 * w = 0.25, 1.5 rounds back to 2), so a swept edge left a faint permanent residue (alpha 1–3 over
 * the sky). Within `SNAP` of the frame on every channel the frame is taken as it is; channels move
 * together, so the result stays premultiplied.
 *
 * V-L3D-1 (M-281): three floors the canvas (`canvas.width = floor(css · ratio)`) but rounds the
 * viewport (`round(css · ratio)`), so at 447.5 px the buffer is 447 and the viewport 448. The
 * history is therefore sized to the viewport, the space the scene and the quad are drawn in: texel
 * i is pixel i, and the column / row past the buffer is never on screen.
 */
import {
  FramebufferTexture,
  Mesh,
  NoBlending,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  type Texture,
  Vector4,
} from 'three'

/** The renderer calls the history uses (a structural subset of `WebGLRenderer`, so a test can stand in). */
export interface HistoryRenderer {
  autoClear: boolean
  copyFramebufferToTexture: (texture: FramebufferTexture) => void
  getCurrentViewport: (target: Vector4) => Vector4
  getContext: () => { TEXTURE0: number }
  render: (scene: Scene, camera: OrthographicCamera) => void
  state: { activeTexture: (slot: number) => void }
}

export interface TurntableHistory {
  /** Call right after a frame is drawn to the canvas: `blend` when the turntable is the only motion. */
  afterDraw: (blend: boolean) => void
  dispose: () => void
}

/** Within this many 8-bit levels of the frame on every channel, the frame is shown as it is. */
const SNAP_LEVELS = 2.5

export function createTurntableHistory(
  renderer: HistoryRenderer,
  weight: number,
): TurntableHistory {
  const history: { value: Texture | null } = { value: null }
  const current: { value: Texture | null } = { value: null }
  const material = new ShaderMaterial({
    uniforms: { history, current, weight: { value: weight }, snap: { value: SNAP_LEVELS / 255 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D history;
      uniform sampler2D current;
      uniform float weight;
      uniform float snap;
      varying vec2 vUv;
      void main() {
        vec4 frame = texture2D(current, vUv);
        vec4 mixed = mix(texture2D(history, vUv), frame, weight);
        vec4 gap = abs(frame - mixed);
        gl_FragColor = max(max(gap.r, gap.g), max(gap.b, gap.a)) < snap ? frame : mixed;
      }`,
    blending: NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })
  const geometry = new PlaneGeometry(2, 2)
  const quad = new Mesh(geometry, material)
  quad.frustumCulled = false
  const scene = new Scene()
  scene.add(quad)
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  const viewport = new Vector4()
  let historyTexture: FramebufferTexture | null = null
  let frameTexture: FramebufferTexture | null = null
  let valid = false
  /**
   * `copyFramebufferToTexture` copies into the texture on the ACTIVE unit, and three skips the unit
   * switch when the texture is already cached on unit 0. After the mix pass unit 1 (the frame) is
   * active while the history is cached on unit 0, so the history copy landed in the frame texture
   * and the history went stale (ghost copies). Unit 0 is made active before every copy.
   */
  const copyInto = (texture: FramebufferTexture): void => {
    renderer.state.activeTexture(renderer.getContext().TEXTURE0)
    renderer.copyFramebufferToTexture(texture)
  }

  const afterDraw = (blend: boolean): void => {
    if (!blend) {
      valid = false
      return
    }
    // The screen viewport, in buffer pixels: the space this frame was drawn in (V-L3D-1).
    renderer.getCurrentViewport(viewport)
    const width = viewport.z
    const height = viewport.w
    if (
      !historyTexture ||
      !frameTexture ||
      historyTexture.image.width !== width ||
      historyTexture.image.height !== height
    ) {
      historyTexture?.dispose()
      frameTexture?.dispose()
      historyTexture = new FramebufferTexture(width, height)
      frameTexture = new FramebufferTexture(width, height)
      history.value = historyTexture
      current.value = frameTexture
      valid = false
    }
    if (valid) {
      copyInto(frameTexture)
      const autoClear = renderer.autoClear
      renderer.autoClear = false
      renderer.render(scene, camera)
      renderer.autoClear = autoClear
    }
    copyInto(historyTexture)
    valid = true
  }

  return {
    afterDraw,
    dispose: () => {
      historyTexture?.dispose()
      frameTexture?.dispose()
      geometry.dispose()
      material.dispose()
    },
  }
}
