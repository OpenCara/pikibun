const IMAGE_TYPE = /^image\/[a-z0-9.+-]+$/i;

export function imageDataUri(bytes: Uint8Array, type: string): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return `data:${IMAGE_TYPE.test(type) ? type.toLowerCase() : "application/octet-stream"};base64,${btoa(binary)}`;
}
