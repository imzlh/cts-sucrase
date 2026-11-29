import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const sourcePath = fileURLToPath(new URL('../src/util/decoratorLowering.ts', import.meta.url));
const {outputFiles} = await build({
  entryPoints: [sourcePath],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'es2022',
  write: false,
});
const lowering = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

test('lowering plans preserve the complete class and member decorator groups', () => {
  const classDecorator = {startToken: 0};
  const firstMemberDecorator = {startToken: 5};
  const secondMemberDecorator = {startToken: 11};
  const plainElement = {decorators: []};
  const firstElement = {decorators: [firstMemberDecorator]};
  const secondElement = {decorators: [secondMemberDecorator]};
  const decoratedClass = {
    classToken: 2,
    start: 0,
    decorators: [classDecorator],
    elements: [plainElement, firstElement, secondElement],
  };

  const plans = lowering.createDecoratorLoweringPlans([decoratedClass]);
  const plan = plans.byClassToken.get(2);

  assert.equal(plan.decoratedClass, decoratedClass);
  assert.deepEqual(plan.classDecorators, [classDecorator]);
  assert.deepEqual(plan.elements.map(({element}) => element), decoratedClass.elements);
  assert.deepEqual(plan.decoratedElements.map(({element}) => element), [firstElement, secondElement]);
  assert.equal(plans.byDecoratorToken.get(classDecorator.startToken), plan);
  assert.equal(plans.byDecoratorToken.get(firstMemberDecorator.startToken), plan);
  assert.equal(plans.byDecoratorToken.get(secondMemberDecorator.startToken), plan);
});

test('decorated CJS prepass preserves source decorators without injecting runtime code', async () => {
  const sourcePath = fileURLToPath(new URL('../src/cno.ts', import.meta.url));
  const {outputFiles} = await build({
    entryPoints: [sourcePath],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    write: false,
    define: { 'import.meta.use': '__sucraseUse' },
    banner: {js: 'const __sucraseUse = () => ({});'},
  });
  const api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
  const source = '@sealed class Example { @sealed method(value: number) {} }';
  const output = api.transformCnoCode(
    source,
    'decorated.ts',
    true,
    false,
    'React.createElement',
    'React.Fragment',
    true,
    true,
  );

  assert.match(output, /@sealed\s+class Example/);
  assert.match(output, /@sealed\s+method\(value\)\s*\{\}/);
  assert.doesNotMatch(output, /constructor\s*\(|_esDecorate|_runInitializers|_extraInitializers/);
});
