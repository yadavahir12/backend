export function normalizeMobileNumber(value) {
  if (typeof value !== 'string') return null
  const input = value.trim()
  if (!/^\+?[0-9\s().-]+$/.test(input)) return null

  let digits = input.replace(/\D/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (digits.length < 7 || digits.length > 15) return null
  return `+${digits}`
}
