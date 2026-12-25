import { describe, expect, it } from 'vitest'
import { carry, commitRemarks, stepOf } from '@/lib/resolution'
import type { Pick } from '@/state/store'

const take = (text: string): Pick => ({ from: 'ours', text, written: null })
describe('decisiones que siguen a su tramo', () => {
  it('dos tramos iguales conservan cada uno la suya', () => {
    expect(carry({ ids: ['X', 'X'], picks: [take('uno'), take('dos')] }, ['X', 'X'])).toEqual({ picks: [take('uno'), take('dos')], lost: 0 })
    expect(carry({ ids: ['X', 'Y', 'X'], picks: [null, take('y'), take('dos')] }, ['X', 'Y', 'X'])).toEqual({ picks: [null, take('y'), take('dos')], lost: 0 })
  })
  it('si desaparece uno de los iguales, se vuelve a preguntar en vez de copiar', () => {
    expect(carry({ ids: ['X', 'Y', 'X'], picks: [take('uno'), take('y'), take('dos')] }, ['Y', 'X'])).toEqual({ picks: [take('y'), null], lost: 1 })
  })
  it('un tramo que ya no está no cuenta como decisión perdida', () => {
    expect(carry({ ids: ['X', 'Y'], picks: [take('x'), take('y')] }, ['Y'])).toEqual({ picks: [take('y')], lost: 0 })
  })
})
it('el siguiente paso se dice con precisión', () => {
  expect([stepOf(2, 0), stepOf(2, 1), stepOf(2, 2), stepOf(1, 1), stepOf(0, 0)]).toEqual(['0 de 2 decididos', '1 de 2 decididos', '2 de 2 decididos · falta guardar', '1 de 1 decidido · falta guardar', 'Guardado · falta marcar como resuelto'])
})
describe('lo que se cuenta de un commit', () => {
  const outcome = { oid: 'a', subject: 's', branch: 'main', contentChanged: false, aside: [] as { path: string; committed: boolean }[] }
  const left = (...paths: string[]) => paths.map((path) => ({ path, committed: false }))
  it('uno normal no dice nada más, y lo ajeno se nombra', () => {
    expect(commitRemarks(outcome)).toBeUndefined()
    expect(commitRemarks({ ...outcome, aside: left('a', 'b', 'c', 'd') })).toBe('Otro programa ha cambiado el índice mientras confirmabas: a, b, c y 1 más. No ha entrado en el commit y sigue como lo dejó.')
    expect(commitRemarks({ ...outcome, contentChanged: true })).toContain('Un hook cambió')
    expect(commitRemarks({ ...outcome, aside: null })).toContain('No se ha podido leer el índice')
  })
  it('en un archivo que sí entra, distingue la versión confirmada de la que queda preparada', () => {
    const both = commitRemarks({ ...outcome, aside: [...left('ajeno.txt'), { path: 'f.txt', committed: true }] })!
    expect(both.split('\n')).toEqual([
      'Otro programa ha cambiado el índice mientras confirmabas: ajeno.txt. No ha entrado en el commit y sigue como lo dejó.',
      'Otro programa ha preparado otra versión mientras confirmabas: f.txt. El commit lleva la que revisaste; la nueva sigue en el índice, sin confirmar.'
    ])
    // Si además un hook la cambió, la del commit ya no es la revisada.
    expect(commitRemarks({ ...outcome, contentChanged: true, aside: [{ path: 'f.txt', committed: true }] })).toContain('El commit lleva la anterior')
  })
})
