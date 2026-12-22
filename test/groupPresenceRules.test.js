import test from 'node:test'
import assert from 'node:assert/strict'
import { countOnlineGroupMembers } from '../src/groupPresenceRules.js'

test('counts distinct connected group members, not sockets or voice seats', () => {
  const sockets = [
    { data: { userId: 'member-1', groupIds: ['group-a'] } },
    { data: { userId: 'member-1', groupIds: ['group-a'] } },
    { data: { userId: 'member-2', groupIds: ['group-a'] } },
    { data: { userId: 'member-3', groupIds: ['group-b'] } },
    { data: { groupIds: ['group-a'] } },
  ]

  assert.equal(countOnlineGroupMembers('group-a', sockets), 2)
})
