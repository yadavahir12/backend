export const MAX_DIRECT_MESSAGE_IMAGE_BYTES = 1024 * 1024

const imageDataUrlPattern = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function parseDirectMessageImageDataUrl(value) {
  if (typeof value !== 'string') return null
  const match = imageDataUrlPattern.exec(value)
  if (!match) return null

  const [, contentType, encodedImage] = match
  const content = Buffer.from(encodedImage, 'base64')
  if (
    content.length === 0
    || content.length > MAX_DIRECT_MESSAGE_IMAGE_BYTES
    || content.toString('base64') !== encodedImage
  ) return null

  const isValidImage = contentType === 'image/png'
    ? content.subarray(0, pngSignature.length).equals(pngSignature)
    : contentType === 'image/jpeg'
      ? content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff
      : content.length >= 12
        && content.toString('ascii', 0, 4) === 'RIFF'
        && content.toString('ascii', 8, 12) === 'WEBP'
  if (!isValidImage) return null

  return { contentType, content, byteSize: content.length }
}

export function toDirectMessageImageDataUrl(contentType, content) {
  return content ? `data:${contentType};base64,${content.toString('base64')}` : null
}
