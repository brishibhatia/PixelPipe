export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const formats = ['png', 'jpeg', 'webp'];
export const costs = { resize: 2, compress: 1, convert: 2, crop: 2, thumbnail: 1, quality: 1 };

function integer(value, label, min = 1, max = 4096) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(400, 'INVALID_OPTIONS', `${label} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

export function transformOptions(input, image) {
  const { operation, width, height, left, top, quality, format } = input || {};
  if (typeof operation !== 'string' || !Object.hasOwn(costs, operation)) {
    throw new ApiError(400, 'INVALID_OPTIONS', 'Choose a supported transformation.');
  }
  const options = { operation, format: image.format };
  if (operation === 'convert') {
    if (!formats.includes(format)) throw new ApiError(400, 'INVALID_OPTIONS', 'Choose PNG, JPEG, or WebP.');
    options.format = format;
  }
  if (['resize', 'crop', 'thumbnail'].includes(operation)) {
    options.width = integer(width, 'Width');
    options.height = integer(height, 'Height');
  }
  if (operation === 'crop') {
    options.left = integer(left, 'Left', 0, image.width - 1);
    options.top = integer(top, 'Top', 0, image.height - 1);
    if (options.left + options.width > image.width || options.top + options.height > image.height) {
      throw new ApiError(400, 'INVALID_OPTIONS', 'The crop must fit inside the original image.');
    }
  }
  if (operation === 'compress' || operation === 'quality') {
    options.quality = integer(quality ?? 75, 'Quality', 1, 100);
  }
  return { options, cost: costs[operation] };
}
