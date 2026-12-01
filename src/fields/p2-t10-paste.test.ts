import { describe, expect, it } from 'vitest'

import {
  limitedRichTextField,
  normalizePastedLexicalState,
  validateLimitedLexicalState,
} from './richText'

/**
 * P2-T10 §7 — what Lexical 0.50 builds from text pasted out of Word or Google Docs: a `tab` node
 * for each tab character, and underline (8), strikethrough (4), subscript (32) and superscript
 * (64) marks read from the pasted HTML (`applyTextFormatFromStyle`), next to bold (1).
 */
const pastedFromWord = {
  root: {
    type: 'root',
    direction: 'ltr',
    format: '',
    indent: 0,
    version: 1,
    children: [
      {
        type: 'paragraph',
        direction: 'ltr',
        format: '',
        indent: 0,
        version: 1,
        textFormat: 0,
        textStyle: '',
        children: [
          {
            type: 'text',
            text: 'Scope',
            format: 1 | 8,
            detail: 0,
            mode: 'normal',
            style: '',
            version: 1,
          },
          { type: 'tab', text: '\t', format: 8, detail: 2, mode: 'normal', style: '', version: 1 },
          {
            type: 'text',
            text: 'HVAC',
            format: 4,
            detail: 0,
            mode: 'normal',
            style: '',
            version: 1,
          },
          { type: 'text', text: 'CO', format: 0, detail: 0, mode: 'normal', style: '', version: 1 },
          { type: 'text', text: '2', format: 32, detail: 0, mode: 'normal', style: '', version: 1 },
          {
            type: 'text',
            text: 'm',
            format: 2 | 64,
            detail: 0,
            mode: 'normal',
            style: '',
            version: 1,
          },
        ],
      },
    ],
  },
}

type FieldValidate = (value: unknown, options: unknown) => Promise<true | string> | true | string

describe('P2-T10 §7 pasting from Word or Google Docs does not block a save', () => {
  it('the pasted content was refused before (the I2 check itself is unchanged)', () => {
    expect(validateLimitedLexicalState(pastedFromWord)).not.toBe(true)
  })

  it('turns tabs into spaces and drops marks other than bold and italic, keeping the text', () => {
    const normalised = normalizePastedLexicalState(pastedFromWord) as typeof pastedFromWord
    expect(validateLimitedLexicalState(normalised)).toBe(true)
    const children = normalised.root.children[0]?.children ?? []
    expect(children.map((child) => [child.type, child.text, child.format])).toEqual([
      ['text', 'Scope', 1],
      ['text', ' ', 0],
      ['text', 'HVAC', 0],
      ['text', 'CO', 0],
      ['text', '2', 0],
      ['text', 'm', 2],
    ])
    // The input is not changed.
    expect(pastedFromWord.root.children[0]?.children[1]?.type).toBe('tab')
  })

  it("the field's own check accepts the pasted content (save and publish)", async () => {
    const field = limitedRichTextField()
    const validate = field.validate as unknown as FieldValidate
    expect(await validate(pastedFromWord, {})).toBe(true)
  })

  it('still refuses what is not allowed (I2, I3)', async () => {
    const field = limitedRichTextField()
    const validate = field.validate as unknown as FieldValidate
    const withScript = {
      root: { type: 'root', children: [{ type: 'script', children: [] }] },
    }
    const withH1 = {
      root: { type: 'root', children: [{ type: 'heading', tag: 'h1', children: [] }] },
    }
    const withStyle = {
      root: {
        type: 'root',
        children: [
          {
            type: 'paragraph',
            children: [{ type: 'text', text: 'x', format: 0, style: 'color: red' }],
          },
        ],
      },
    }
    const withJsLink = {
      root: {
        type: 'root',
        children: [
          {
            type: 'paragraph',
            children: [
              {
                type: 'link',
                fields: { linkType: 'custom', url: 'javascript:alert(1)' },
                children: [{ type: 'text', text: 'x', format: 8 }],
              },
            ],
          },
        ],
      },
    }
    for (const value of [withScript, withH1, withStyle, withJsLink]) {
      expect(await validate(value, {})).not.toBe(true)
    }
  })
})
