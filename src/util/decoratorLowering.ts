import type {DecoratedClass, DecoratedElement, DecoratorRecord} from "../parser/decorators";

export interface DecoratorElementPlan {
  element: DecoratedElement;
  decorators: ReadonlyArray<DecoratorRecord>;
}

export interface DecoratorLoweringPlan {
  decoratedClass: DecoratedClass;
  classDecorators: ReadonlyArray<DecoratorRecord>;
  elements: ReadonlyArray<DecoratorElementPlan>;
  decoratedElements: ReadonlyArray<DecoratorElementPlan>;
}

export interface DecoratorLoweringPlans {
  byStartToken: Map<number, DecoratorLoweringPlan>;
  byClassToken: Map<number, DecoratorLoweringPlan>;
  byDecoratorToken: Map<number, DecoratorLoweringPlan>;
}

export function createDecoratorLoweringPlan(decoratedClass: DecoratedClass): DecoratorLoweringPlan {
  const elements = decoratedClass.elements.map((element) => ({
    element,
    decorators: element.decorators,
  }));
  return {
    decoratedClass,
    classDecorators: decoratedClass.decorators,
    elements,
    decoratedElements: elements.filter((element) => element.decorators.length > 0),
  };
}

export function createDecoratorLoweringPlans(
  decoratedClasses: Array<DecoratedClass>,
): DecoratorLoweringPlans {
  const byClassToken = new Map<number, DecoratorLoweringPlan>();
  const byStartToken = new Map<number, DecoratorLoweringPlan>();
  const byDecoratorToken = new Map<number, DecoratorLoweringPlan>();
  for (const decoratedClass of decoratedClasses) {
    const plan = createDecoratorLoweringPlan(decoratedClass);
    byClassToken.set(decoratedClass.classToken, plan);
    byStartToken.set(decoratedClass.statementStartToken, plan);
    for (const decorator of plan.classDecorators) {
      byDecoratorToken.set(decorator.startToken, plan);
    }
    for (const element of plan.decoratedElements) {
      for (const decorator of element.decorators) {
        byDecoratorToken.set(decorator.startToken, plan);
      }
    }
  }
  return {byStartToken, byClassToken, byDecoratorToken};
}

export function decoratorLoweringError(plan: DecoratorLoweringPlan): Error {
  return new Error(
    `Standard decorators cannot be transformed by Sucrase at offset ${plan.decoratedClass.start}.`,
  );
}

export function unsupportedDecoratorLoweringError(plan: DecoratorLoweringPlan, reason: string): Error {
  return new Error(
    `Standard decorators cannot be transformed by Sucrase at offset ${plan.decoratedClass.start}: ${reason}.`,
  );
}
