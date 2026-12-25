export const MAX_PROFILE_AVATAR_BYTES = 700 * 1024

const avatarDataUrlPattern = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function isValidProfileAvatarDataUrl(value) {
  if (typeof value !== 'string') return false

  const match = avatarDataUrlPattern.exec(value)
  if (!match) return false

  const [, format, encodedImage] = match
  const image = Buffer.from(encodedImage, 'base64')
  if (
    image.length === 0
    || image.length > MAX_PROFILE_AVATAR_BYTES
    || image.toString('base64') !== encodedImage
  ) return false

  if (format === 'png') return image.subarray(0, pngSignature.length).equals(pngSignature)
  if (format === 'jpeg') return image.length >= 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff
  return image.length >= 12
    && image.toString('ascii', 0, 4) === 'RIFF'
    && image.toString('ascii', 8, 12) === 'WEBP'
}
