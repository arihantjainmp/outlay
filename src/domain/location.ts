import { z } from 'zod';
import type { MessageLocationDetails } from './types';

const NUMERIC_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function coordinateSchema(label: string, min: number, max: number) {
  return z.union([z.number(), z.string().trim().min(1).max(32)]).transform((value, ctx) => {
    const text = typeof value === 'string' ? value.trim() : null;
    const parsed = typeof value === 'number' ? value : Number(text);
    if (
      (text !== null && !NUMERIC_PATTERN.test(text)) ||
      !Number.isFinite(parsed) ||
      parsed < min ||
      parsed > max
    ) {
      ctx.addIssue({
        code: 'custom',
        message: `${label} must be a number between ${min} and ${max}`,
      });
      return z.NEVER;
    }
    return parsed;
  });
}

const altitudeSchema = z
  .union([z.number(), z.string().trim().max(32), z.null()])
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value === null || value === '') return undefined;
    const text = typeof value === 'string' ? value.trim() : null;
    const parsed = typeof value === 'number' ? value : Number(text);
    if (
      (text !== null && !NUMERIC_PATTERN.test(text)) ||
      !Number.isFinite(parsed) ||
      parsed < -1000 ||
      parsed > 100000
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'altitude must be a number between -1000 and 100000 metres',
      });
      return z.NEVER;
    }
    return parsed;
  });

function optionalText(max: number) {
  return z
    .union([z.string().max(max), z.null()])
    .optional()
    .transform((value) => {
      if (value === null || value === undefined) return undefined;
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    });
}

export const locationObjectSchema = z.strictObject({
  latitude: coordinateSchema('latitude', -90, 90),
  longitude: coordinateSchema('longitude', -180, 180),
  altitude: altitudeSchema,
  name: optionalText(200),
  street: optionalText(256),
  city: optionalText(128),
  state: optionalText(128),
  postalCode: optionalText(32),
  country: optionalText(128),
  label: optionalText(256),
});

export const locationInputSchema = z.union([
  z.string().trim().min(1, 'location must not be empty').max(256),
  locationObjectSchema,
]);

export type LocationObjectInput = z.output<typeof locationObjectSchema>;
export type LocationInput = z.output<typeof locationInputSchema>;

export interface NormalizedLocation {
  label: string;
  details: MessageLocationDetails | null;
}

function formatCoordinate(value: number): string {
  const fixed = value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return fixed === '-0' ? '0' : fixed;
}

export function deriveLocationLabel(details: MessageLocationDetails): string {
  const parts = [
    details.name,
    details.street,
    details.city,
    details.state,
    details.postalCode,
    details.country,
  ].filter((part): part is string => Boolean(part));
  if (parts.length > 0) return parts.join(', ').slice(0, 256);
  return `${formatCoordinate(details.latitude)}, ${formatCoordinate(details.longitude)}`;
}

export function normalizeLocationInput(input: LocationInput): NormalizedLocation {
  if (typeof input === 'string') return { label: input, details: null };
  const details: MessageLocationDetails = {
    latitude: input.latitude,
    longitude: input.longitude,
    ...(input.altitude !== undefined ? { altitude: input.altitude } : {}),
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.street !== undefined ? { street: input.street } : {}),
    ...(input.city !== undefined ? { city: input.city } : {}),
    ...(input.state !== undefined ? { state: input.state } : {}),
    ...(input.postalCode !== undefined ? { postalCode: input.postalCode } : {}),
    ...(input.country !== undefined ? { country: input.country } : {}),
  };
  return { label: input.label ?? deriveLocationLabel(details), details };
}

export function parseStoredLocationDetails(value: unknown): MessageLocationDetails | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const latitude = record.latitude;
  const longitude = record.longitude;
  if (
    typeof latitude !== 'number' ||
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    typeof longitude !== 'number' ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }
  const details: MessageLocationDetails = { latitude, longitude };
  if (
    typeof record.altitude === 'number' &&
    Number.isFinite(record.altitude) &&
    record.altitude >= -1000 &&
    record.altitude <= 100000
  ) {
    details.altitude = record.altitude;
  }
  for (const key of ['name', 'street', 'city', 'state', 'postalCode', 'country'] as const) {
    const text = record[key];
    if (typeof text === 'string' && text.trim()) details[key] = text.trim();
  }
  return details;
}
