import test from 'node:test'
import assert from 'node:assert/strict'
import { GAME_COLORS, LEADERBOARD_METRIC, calculateDiamondWinReward, compareCoinBalances, compareTotalWins, generateFairGameResult, isValidColor, rankCoinBalances } from '../src/gameRules.js'

test('uses the confirmed virtual game colors', () => {
  assert.deepEqual(GAME_COLORS, ['Red', 'Green', 'Violet'])
  assert.equal(isValidColor('Red'), true)
  assert.equal(isValidColor('Mint'), false)
})

test('generates results from the configured colors without player-selection input', () => {
  assert.equal(generateFairGameResult.length, 0)
  for (let index = 0; index < 100; index += 1) assert.ok(GAME_COLORS.includes(generateFairGameResult()))
  assert.throws(() => generateFairGameResult([]), /At least one game result/)
})

test('calculates the 5-percent Diamond win reward with exact upward rounding', () => {
  assert.deepEqual([20, 50, 80, 100, 200].map(calculateDiamondWinReward), [21, 53, 84, 105, 210])
  assert.equal(calculateDiamondWinReward(1), 2)
  assert.throws(() => calculateDiamondWinReward(0), /INVALID_DIAMOND_REWARD_STAKE/)
  assert.throws(() => calculateDiamondWinReward(1.5), /INVALID_DIAMOND_REWARD_STAKE/)
})

test('ranks users by total wins descending', () => {
  assert.equal(LEADERBOARD_METRIC, 'total_wins')
  assert.ok(compareTotalWins({ wins: 12 }, { wins: 4 }) < 0)
  assert.ok(compareTotalWins({ wins: 4 }, { wins: 12 }) > 0)
})

test('ranks users by coin balance descending', () => {
  assert.ok(compareCoinBalances({ coins: 839 }, { coins: 762 }) < 0)
  assert.ok(compareCoinBalances({ coins: 762 }, { coins: 839 }) > 0)
  assert.equal(compareCoinBalances({ coins: 839 }, { coins: 839 }), 0)
})

test('recalculates coin ranks from the highest balance', () => {
  const rows = rankCoinBalances([{ user: { id: 'lower' }, coins: 762 }, { user: { id: 'leader' }, coins: 839 }])
  assert.deepEqual(rows.map(({ user, coins, rank, metric }) => ({ id: user.id, coins, rank, metric })), [
    { id: 'leader', coins: 839, rank: 1, metric: 'coin_balance' },
    { id: 'lower', coins: 762, rank: 2, metric: 'coin_balance' },
  ])
})
