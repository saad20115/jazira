/**
 * Owner note 2026-12-09 / V-L3D-1 (M-281): the turntable history must be registered 1:1 with the
 * space the frame is drawn in. three floors the canvas but rounds the viewport, so a 358 CSS px card
 * at ratio 1.25 (447.5) has a 447 px buffer and a 448 px viewport. A history sized to the buffer is
 * stretched by 448/447 on every blend and stacks shifted copies.
 */
import type { FramebufferTexture, Object3D, Scene, Vector2, Vector4 } from 'three'
import { describe, expect, it } from 'vitest'

import { createTurntableHistory } from './components/systems3d/viewer/turntableHistory'

/** A renderer stand-in with three 0.186.1's sizes for a 358 × 358 CSS canvas at ratio 1.25. */
function fakeRenderer(css: number, ratio: number) {
  const buffer = Math.floor(css * ratio)
  const viewport = Math.round(css * ratio)
  const TEXTURE0 = 0x84c0
  // three 0.186.1 copies into the texture on the active unit; the mix pass leaves unit 1 active.
  let activeUnit = TEXTURE0
  const copies: { width: number; height: number; texture: FramebufferTexture; unit: number }[] = []
  const draws: { history: unknown; current: unknown; autoClear: boolean }[] = []
  const renderer = {
    autoClear: true,
    getCurrentViewport: (target: Vector4) => target.set(0, 0, viewport, viewport),
    // Present so a buffer-sized history (the V-L3D-1 code) runs and is caught by the assertions.
    getDrawingBufferSize: (target: Vector2) => target.set(buffer, buffer),
    getContext: () => ({ TEXTURE0 }),
    state: {
      activeTexture: (slot: number) => {
        activeUnit = slot
      },
    },
    copyFramebufferToTexture: (texture: FramebufferTexture) => {
      copies.push({
        width: texture.image.width,
        height: texture.image.height,
        texture,
        unit: activeUnit - TEXTURE0,
      })
    },
    render: (scene: Scene) => {
      const quad = scene.children[0] as Object3D & {
        material: { uniforms: { history: { value: unknown }; current: { value: unknown } } }
      }
      const { history, current } = quad.material.uniforms
      draws.push({ history: history.value, current: current.value, autoClear: renderer.autoClear })
      // history on unit 0, frame on unit 1: three leaves the last bound unit active.
      activeUnit = TEXTURE0 + 1
    },
  }
  return { renderer, copies, draws, buffer, viewport }
}

describe('turntable history (V-L3D-1)', () => {
  it('at 447.5 buffer px the history is the 448 px viewport, not the 447 px buffer', () => {
    const { renderer, copies, draws, buffer, viewport } = fakeRenderer(358, 1.25)
    expect([buffer, viewport]).toEqual([447, 448])
    const history = createTurntableHistory(renderer, 0.25)
    history.afterDraw(true)
    history.afterDraw(true)
    // Frame 1 copies the history; frame 2 copies the frame, mixes, and copies the next history.
    expect(copies.map(({ width, height }) => [width, height])).toEqual([
      [448, 448],
      [448, 448],
      [448, 448],
    ])
    expect(draws).toHaveLength(1)
    expect(draws[0]?.history).toBe(copies[0]?.texture)
    expect(draws[0]?.current).toBe(copies[1]?.texture)
    expect(copies[2]?.texture).toBe(copies[0]?.texture)
    expect(draws[0]?.autoClear).toBe(false)
    expect(renderer.autoClear).toBe(true)
    history.dispose()
  })

  it('every copy lands on unit 0, also right after the mix pass left unit 1 active', () => {
    const { renderer, copies } = fakeRenderer(600, 1)
    const history = createTurntableHistory(renderer, 0.25)
    for (let i = 0; i < 4; i += 1) history.afterDraw(true)
    expect(copies.map(({ unit }) => unit)).toEqual([0, 0, 0, 0, 0, 0, 0])
    history.dispose()
  })

  it('a whole-pixel size keeps buffer, viewport and history equal', () => {
    const { renderer, copies, buffer, viewport } = fakeRenderer(360, 1.25)
    expect([buffer, viewport]).toEqual([450, 450])
    const history = createTurntableHistory(renderer, 0.25)
    history.afterDraw(true)
    expect(copies.map(({ width, height }) => [width, height])).toEqual([[450, 450]])
    history.dispose()
  })

  it('a plain frame drops the history: the next blended frame copies without blending', () => {
    const { renderer, copies, draws } = fakeRenderer(600, 1)
    const history = createTurntableHistory(renderer, 0.25)
    history.afterDraw(true)
    history.afterDraw(false)
    history.afterDraw(true)
    expect(copies).toHaveLength(2)
    expect(draws).toHaveLength(0)
    history.dispose()
  })
})
