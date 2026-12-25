import { describe, expect, it } from 'vitest'
import { textRelation, withLine, withoutLine } from '../../src/shared/task-text'
import { branchFor, slug } from '../../src/main/tasks/names'
import { htmlToText, isRich, textToHtml } from '../../src/main/tasks/text'

describe('lo que dice una PR de una tarea', () => {
  const says = (body: string, ref = 'acme/tienda#12', repo: string | null = 'acme/tienda'): string => textRelation(body, ref, repo)
  it('distingue cerrar de nombrar', () => {
    for (const t of ['Closes #12', 'closes: acme/tienda#12', 'Fixes acme/tienda#12.', 'a\n\nResolved https://github.com/acme/tienda/issues/12', 'Closes GH-12']) expect(says(t), t).toBe('closes')
    for (const t of ['Ver #12', 'Tarea: acme/tienda#12', '(#12)', 'No cierra #12', 'Discloses #12']) expect(says(t), t).toBe('mention')
    for (const t of ['', '#123', 'otra/tienda#12', 'x#12', '`Closes #12`', '```\nCloses #12\n```', 'color #12ab']) expect(says(t), t).toBe('none')
  })
  it('`#12` solo vale en su repositorio, y en Azure manda AB#', () => {
    expect(says('Closes #12', 'acme/tienda#12', 'acme/otro')).toBe('none'); expect(says('Closes acme/tienda#12', 'acme/tienda#12', 'acme/otro')).toBe('closes')
    expect(says('Tarea: AB#4521', 'AB#4521')).toBe('mention'); expect(says('Fixes AB#4521', 'AB#4521')).toBe('closes'); expect(says('AB#45210 #4521', 'AB#4521')).toBe('none')
  })
  it('añade su línea una vez y la quita sin tocar lo demás', () => {
    const own = 'Qué cambia\n\n- uno\n'; const once = withLine(own, 'Tarea: AB#1'); expect(once).toBe('Qué cambia\n\n- uno\n\nTarea: AB#1'); expect(withLine(once, 'Tarea: AB#1')).toBe(once); expect(withLine(once, 'Tarea: AB#2')).toBe(`${once}\nTarea: AB#2`); expect(withoutLine(once, 'Tarea: AB#1')).toBe('Qué cambia\n\n- uno'); expect(withLine('', 'Closes a/b#1')).toBe('Closes a/b#1')
  })
})
describe('nombre de rama', () => {
  it('sale siempre igual, sin acentos, sin relleno y con un largo razonable', () => {
    expect(branchFor({ number: 4521, title: 'Cálculo de comisiones', type: 'User Story' })).toBe('feature/4521-calculo-comisiones'); expect(branchFor({ number: 7, title: '¡¿?!', type: 'Bug' })).toBe('fix/7'); expect(branchFor({ number: 8, title: 'de la', type: null })).toBe('feature/8-de-la')
    expect(slug('Añadir el botón «Exportar» a la página de liquidaciones mensuales del equipo comercial')).toBe('anadir-boton-exportar-pagina-liquidaciones'); expect(slug('a'.repeat(80))).toHaveLength(44); expect(slug('日本語')).toBe(''); expect(slug('../../etc; rm -rf ~')).toBe('etc-rm-rf')
  })
})
describe('descripciones de Azure', () => {
  it('se leen como texto, sin nada que se pueda ejecutar', () => {
    expect(htmlToText('<div>Uno&nbsp;&amp; dos<br>tres</div><ul><li>a</li><li>b</li></ul><script>alert(1)</script><img src=x onerror=alert(1)>&lt;b&gt;')).toBe('Uno & dos\ntres\n\n- a\n- b\n<b>'); expect(htmlToText('&#x1F600;&#0;&#99999999;')).toBe('😀&#0;&#99999999;')
  })
  it('ida y vuelta conserva lo escrito, y lo que tiene formato se reconoce', () => {
    const t = 'uno <b> & "dos"\n\ntres'; expect(htmlToText(textToHtml(t))).toBe(t); expect(isRich(textToHtml(t))).toBe(false); expect(isRich('<div>a</div><p>b<br></p>')).toBe(false); for (const h of ['<b>a</b>', '<ul><li>a</li></ul>', '<div style="color:red">a</div>', '<img src=x>']) expect(isRich(h), h).toBe(true)
  })
})
