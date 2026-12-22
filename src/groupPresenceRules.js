export function countOnlineGroupMembers(groupId, sockets) {
  const onlineUserIds = new Set()
  for (const socket of sockets) {
    const userId = socket.data?.userId
    const groupIds = socket.data?.groupIds
    if (typeof userId === 'string' && Array.isArray(groupIds) && groupIds.includes(groupId)) {
      onlineUserIds.add(userId)
    }
  }
  return onlineUserIds.size
}
