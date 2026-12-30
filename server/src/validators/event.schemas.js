import { z } from 'zod';
import { EventStatus } from '../models/index.js';

const MAX_CAPACITY = 100_000;
const MAX_PRICE_CENTS = 10_000_000;

const futureDate = z.iso
  .datetime({ offset: true, error: 'startsAt must be an ISO 8601 date-time, e.g. 2027-05-01T19:00:00Z' })
  .transform((value) => new Date(value))
  .refine((date) => date > new Date(), 'startsAt must be in the future');

// JSON numbers only (no coercion): "10" or true are rejected.
const fields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).nullable(),
  venue: z.string().trim().min(1).max(200),
  startsAt: futureDate,
  capacity: z.number().int().min(1).max(MAX_CAPACITY),
  priceCents: z.number().int().min(0).max(MAX_PRICE_CENTS),
};

export const createEventBody = z
  .object({ ...fields, description: fields.description.optional(), priceCents: fields.priceCents.default(0) })
  .strict();

export const updateEventBody = z
  .object(fields)
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'At least one field is required');

/** Accepts a full date-time or a plain date; a plain date covers the whole day (UTC). */
const dateBound = (timeOfDay) =>
  z
    .union([z.iso.datetime({ offset: true }), z.iso.date()], { error: 'Expected YYYY-MM-DD or an ISO 8601 date-time' })
    .transform((value) => new Date(value.includes('T') ? value : `${value}T${timeOfDay}Z`));

const listFields = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().min(1).max(100).optional(), // text in title or description
  venue: z.string().trim().min(1).max(100).optional(),
  from: dateBound('00:00:00.000').optional(),
  to: dateBound('23:59:59.999').optional(),
  sort: z.enum(['startsAt', 'title']).default('startsAt'),
  order: z.enum(['asc', 'desc']).default('asc'),
});

const validRange = [({ from, to }) => !from || !to || from <= to, { message: 'from must not be after to', path: ['from'] }];

export const listEventsQuery = listFields.refine(...validRange);

export const listManagedEventsQuery = listFields
  .extend({ status: z.enum(Object.values(EventStatus)).optional() })
  .refine(...validRange);
