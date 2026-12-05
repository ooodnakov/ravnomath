import {test} from 'node:test';import assert from 'node:assert/strict';import {validateHomework,grade,sanitizeHomework} from './lib.js';import initialHomework from './homework-01.json' with {type:'json'};
const h={title:'Проверка',questions:[{id:'a',type:'number',prompt:'2+2',answer:4},{id:'b',type:'choice',prompt:'Дробь',options:['1/2','1/3'],answer:'1/2'}]};
const f={title:'Дроби',questions:[{id:'f',type:'fraction',prompt:'Сократи 2/4',answer:'1/2'}]};
test('validates homework and hides correct answers',()=>{assert.equal(validateHomework(h),null);assert.equal(JSON.stringify(sanitizeHomework(h)).includes('"answer"'),false);assert.ok(validateHomework({...h,questions:[h.questions[0],h.questions[0]]}))});
test('grades typed answers without accepting malformed submissions',()=>{assert.deepEqual(grade(h,{a:4,b:'1/3'}).results,{a:true,b:false});assert.ok(grade(h,{a:4}).error);assert.ok(grade(h,{a:'4',b:'1/2'}).error);assert.ok(grade(h,{a:4,b:'bad'}).error)});
test('seed homework still validates',()=>{assert.equal(validateHomework(initialHomework),null)});
test('fraction answers accept equivalent fractions and objects',()=>{assert.equal(validateHomework(f),null);assert.deepEqual(grade(f,{f:{numerator:2,denominator:4}}).results,{f:true});assert.deepEqual(grade(f,{f:{numerator:1,denominator:2}}).results,{f:true});assert.deepEqual(grade(f,{f:{numerator:3,denominator:4}}).results,{f:false});assert.deepEqual(grade(f,{f:{numerator:-1,denominator:-2}}).results,{f:true})});
test('rejects zero denominators in validation and grading',()=>{assert.ok(validateHomework({...f,questions:[{...f.questions[0],answer:'1/0'}]}));assert.ok(validateHomework({...f,questions:[{...f.questions[0],answer:'1'}]}));assert.ok(grade(f,{f:{numerator:1,denominator:0}}).error);assert.ok(grade(f,{f:{numerator:1.5,denominator:2}}).error)});
test('skipped questions yield null and need no answer',()=>{const r=grade(h,{a:4,b:'1/3'});assert.deepEqual(r.results,{a:true,b:false});assert.deepEqual(r.skipped,[]);const s=grade(h,{a:4},['b']);assert.deepEqual(s.results,{a:true,b:null});assert.deepEqual(s.answers,{a:4});assert.deepEqual(s.skipped,['b']);assert.deepEqual(grade(h,{},['a','b']).results,{a:null,b:null});assert.deepEqual(grade(h,{},['a','b','unknown','a']).skipped,['a','b'])});
test('unskipped missing answers still error',()=>{assert.ok(grade(h,{a:4},['unknown']).error);assert.ok(grade(h,{a:4},[]).error);assert.ok(grade(h,{a:4},'b').error)});
test('topic survives sanitization',()=>{const withTopic={...h,questions:[{...h.questions[0],topic:'  Числа  '},h.questions[1]]};const clean=sanitizeHomework(withTopic);assert.equal(clean.questions[0].topic,'Числа');assert.equal(JSON.stringify(clean).includes('"answer"'),false)});

import { splitMath, hasMath } from './src/math/parse.js';
test('splits inline and display math',()=>{assert.deepEqual(splitMath('Найди $x^2$ и $$\\frac12$$'),[{type:'text',value:'Найди ',display:false},{type:'math',value:'x^2',display:false},{type:'text',value:' и ',display:false},{type:'math',value:'\\frac12',display:true},{type:'text',value:'',display:false}].filter((p,i,a)=>!(p.type==='text'&&p.value===''&&i===a.length-1)));assert.equal(hasMath('обычный текст'),false);assert.equal(hasMath('$a$'),true)});
test('keeps escapes, unclosed and empty delimiters as text',()=>{assert.deepEqual(splitMath('цена \\$5 и \\$10'),[{type:'text',value:'цена $5 и $10',display:false}]);assert.deepEqual(splitMath('незакрытая $x'),[{type:'text',value:'незакрытая $x',display:false}]);assert.deepEqual(splitMath('пустые $$ и $'),[{type:'text',value:'пустые $$ и $',display:false}]);assert.deepEqual(splitMath(''),[{type:'text',value:'',display:false}])});

import { validateNote, normalizeNote } from './lib.js';
import initialNotes from './notes-01.json' with { type: 'json' };
import { parseMarkdown, parseInline, extractHeadings } from './src/math/markdown.js';

test('validates and normalizes notes including seed notes', () => {
  for (const note of initialNotes) {
    assert.equal(validateNote(note), null);
  }
  assert.ok(validateNote(null));
  assert.ok(validateNote({ title: '  ', content: 'Текст' }));
  assert.ok(validateNote({ title: 'Тема', content: '   ' }));
  assert.ok(validateNote({ title: 'Тема', topic: 'а'.repeat(61), content: 'Текст' }));
  assert.ok(validateNote({ title: 'Тема', summary: 'а'.repeat(301), content: 'Текст' }));
  assert.ok(validateNote({ title: 'Тема', content: 'а'.repeat(40001) }));
  const clean = normalizeNote({ title: '  Дроби  ', topic: '  Числа ', summary: '  Кратко  ', content: 'Строка 1\r\nСтрока 2\n' });
  assert.deepEqual(clean, { title: 'Дроби', topic: 'Числа', summary: 'Кратко', content: 'Строка 1\nСтрока 2' });
});

test('markdown parser preserves inline and multi-line KaTeX math without emphasis corruption', () => {
  const md = [
    '## Формулы с $a_1 + a_2$',
    '',
    'Проверим **жирный $x_1 * y_2$** и *курсив* и переменную foo_bar_baz.',
    '',
    '$$',
    '\\begin{aligned}',
    'a_1 + b_1 &= c_1 \\\\',
    'a_2 + b_2 &= c_2',
    '\\end{aligned}',
    '$$',
  ].join('\n');
  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[0].level, 2);
  assert.deepEqual(extractHeadings(blocks).map(h => h.id), ['sec-1']);

  assert.equal(blocks[1].type, 'paragraph');
  const strong = blocks[1].children.find(n => n.type === 'strong');
  assert.ok(strong);
  assert.ok(strong.children.some(n => n.type === 'math' && n.value === 'x_1 * y_2'));
  assert.ok(blocks[1].children.some(n => n.type === 'text' && n.value.includes('foo_bar_baz')));

  assert.equal(blocks[2].type, 'math_block');
  assert.ok(blocks[2].value.includes('a_1 + b_1 &= c_1 \\\\'));
});

test('markdown tables keep pipes inside KaTeX and blockquotes detect callout variants', () => {
  const md = [
    '| Выражение | Значение |',
    '| :--- | ---: |',
    '| $|x|$ | $5$ |',
    '',
    '> **Правило.** Знаменатель не равен нулю.',
    '',
    '> **Пример.** Вычислим $\\frac{4}{2}$.',
    '> $$\\frac{4}{2} = 2$$',
    '',
    '> **Важно.** Проверяй знак при переносе.',
  ].join('\n');
  const blocks = parseMarkdown(md);
  assert.equal(blocks[0].type, 'table');
  assert.deepEqual(blocks[0].alignments, ['left', 'right']);
  assert.equal(blocks[0].rows[0].length, 2);
  assert.deepEqual(blocks[0].rows[0][0], [{ type: 'math', value: '|x|', display: false }]);
  assert.equal(blocks[1].type, 'blockquote');
  assert.equal(blocks[1].variant, 'rule');
  assert.equal(blocks[2].type, 'blockquote');
  assert.equal(blocks[2].variant, 'example');
  assert.equal(blocks[2].blocks.some(b => b.type === 'math_block'), true);
  assert.equal(blocks[3].type, 'blockquote');
  assert.equal(blocks[3].variant, 'important');
});

test('markdown inline links reject unsafe schemes and keep raw HTML as plain text', () => {
  const safe = parseInline('Смотри [раздел](/notes) и [сайт](https://legacy.example.com)');
  assert.equal(safe.filter(n => n.type === 'link').length, 2);

  const unsafe = parseInline('[клик](javascript:alert(1)) и <script>alert(1)</script>');
  assert.equal(unsafe.some(n => n.type === 'link'), false);
  assert.ok(unsafe.some(n => n.type === 'text' && n.value.includes('<script>alert(1)</script>')));
});
