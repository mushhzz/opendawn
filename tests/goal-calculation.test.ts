import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capacityComparison, calculatedFacts } from '../server/goals/calculation.ts'

const prompt =
  'Compare workshops. Workshop A has 32 seats and costs $49 per person. Workshop B has 45 seats and costs $56 per person. Explain the options for a group of 40 people.'
test('the cost comparison excludes infeasible choices without inventing a larger room or extra charges', () => {
  const out = capacityComparison(prompt)!
  assert.ok(out)
  assert.deepEqual(out.rows, [
    { name: 'Workshop A', capacity: 32, price: '$49', open: -8, total: undefined },
    { name: 'Workshop B', capacity: 45, price: '$56', open: 5, total: '$2,240' },
  ])
  assert.match(out.recommendation, /Workshop B is the only option/)
  assert.match(out.summary, /8 places short/)
  assert.match(out.summary, /Workshop B costs \$7 more per person than Workshop A/)
  assert.doesNotMatch(out.summary, /\$1,960/)
  const exact = capacityComparison(prompt.replace('32 seats', '40 seats'))!
  assert.match(exact.summary, /Every place is needed/)
  assert.match(exact.recommendation, /Workshop A has the lowest listed cost/)
  assert.match(exact.recommendation, /\$1,960/)
  assert.match(
    capacityComparison(prompt.replace('45 seats', '18 seats'))!.recommendation,
    /None of the listed options/,
  )
  const tie = capacityComparison(
    'For 25 attendees. Studio North fits 25 people at £2.51 per head. Studio South holds 28 at £2.51 per person.',
  )!
  assert.match(tie.recommendation, /Studio North and Studio South tie/)
  assert.match(tie.recommendation, /£62.75/)
})
test('no inferred totals for ambiguous price units, currencies, group sizes, constraints, or extracted partial tables', () => {
  for (const text of [
    prompt.replace('per person', 'total'),
    prompt.replace('$49', '£49'),
    prompt.replace('32 seats', 'thirty seats'),
    prompt.replace('group of 40', 'team'),
    prompt + ' Budget is $75.',
    prompt + ' Plus tax.',
    prompt + ' Reserve for 75 guests.',
    prompt + ' Include a discount.',
    prompt.replace('A has', 'B has'),
    prompt.replace('per person', 'per night'),
    prompt.replace('group of 40', 'group of 0'),
  ])
    assert.equal(capacityComparison(text), undefined, text)
  assert.equal(
    calculatedFacts('How much is the total?', [{ name: 'work.csv', text: 'name,cost\nabc,3', partial: true }]),
    undefined,
  )
})
