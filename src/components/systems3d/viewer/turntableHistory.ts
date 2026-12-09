/**
 * Owner note 2026-12-09 ("the model shakes during the auto-rotation"): the idle turntable turns so
 * slowly (a fraction of a pixel per frame) that thin edges (window frames, the crown) step between
 * pixels and flicker. While the turntable is the only motion on screen, each drawn frame is blended
 * with the previous result (`out = w · frame + (1 − w) · history`), which settles the flicker the
 * way a supersampled image would, for one full-screen pass. Any other motion (a drag, a flight, the
 * ease-back) draws plain frames and drops the history, so nothing trails.
 *
 * The blend runs on the drawn canvas (premultiplied RGBA, after tone mapping), after the scene or
 * the composer has drawn to it, so it is the same for every tier.
 *
 * V-L3D-1 (M-281): three floors the canvas (`canvas.width = floor(css · ratio)`) but rounds the
 * viewport (`round(css · ratio)`), so at 447.5 px the buffer is 447 and the viewport 448. The
 * history is therefore sized to the viewport, the space the scene and the quad are drawn in: texel
 * i is pixel i, and the column / row past the buffer is never on screen.
 */
import {
  ConstantAlphaFactor,
  CustomBlending,
  FramebufferTexture,
  Mesh,
  OneFactor,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  type Texture,
  Vector4,
  type WebGLRenderer,
} from 'three'

/** The renderer calls the history uses (a structural subset, so a test can stand in for it). */
export type HistoryRenderer = Pick<
  WebGLRenderer,
  'autoClear' | 'copyFramebufferToTexture' | 'getCurrentViewport' | 'render'
>

export interface TurntableHistory {
  /** Call right after a frame is drawn to the canvas: `blend` when the turntable is the only motion. */
  afterDraw: (blend: boolean) => void
  dispose: () => void
}

export function createTurntableHistory(
  renderer: HistoryRenderer,
  weight: number,
): TurntableHistory {
  const history: { value: Texture | null } = { value: null }
  const material = new ShaderMaterial({
    uniforms: { history, keep: { value: 1 - weight } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D history;
      uniform float keep;
      varying vec2 vUv;
      void main() {
        gl_FragColor = texture2D(history, vUv) * keep;
      }`,
    // dst = frame · w + history · (1 − w), on all four (premultiplied) channels.
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: ConstantAlphaFactor,
    blendAlpha: weight,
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
  let texture: FramebufferTexture | null = null
  let valid = false

  const afterDraw = (blend: boolean): void => {
    if (!blend) {
      valid = false
      return
    }
    // The screen viewport, in buffer pixels: the space this frame was drawn in (V-L3D-1).
    renderer.getCurrentViewport(viewport)
    const width = viewport.z
    const height = viewport.w
    if (!texture || texture.image.width !== width || texture.image.height !== height) {
      texture?.dispose()
      texture = new FramebufferTexture(width, height)
      history.value = texture
      valid = false
    }
    if (valid) {
      const autoClear = renderer.autoClear
      renderer.autoClear = false
      renderer.render(scene, camera)
      renderer.autoClear = autoClear
    }
    renderer.copyFramebufferToTexture(texture)
    valid = true
  }

  return {
    afterDraw,
    dispose: () => {
      texture?.dispose()
      geometry.dispose()
      material.dispose()
    },
  }
}
