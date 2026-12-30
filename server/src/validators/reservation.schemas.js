import { z } from 'zod';
import { MAX_SEATS_PER_RESERVATION } from '../models/index.js';
import { ReservationStatus } from '../services/reservationStateMachine.js';
import { TicketStatus } from '../models/Ticket.js';

export const idParam = (name) => z.object({ [name]: z.coerce.number().int().positive() });

export const createHoldBody = z
  .object({
    quantity: z.coerce.number().int().min(1).max(MAX_SEATS_PER_RESERVATION).default(1),
  })
  .strict();

// Client-generated (e.g. crypto.randomUUID()); same key => same reservation.
export const idempotencyKeySchema = z
  .string({ error: 'Idempotency-Key header is required' })
  .trim()
  .min(8, 'Idempotency-Key must be at least 8 characters')
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/, 'Idempotency-Key may contain only letters, digits, - and _');

const pagination = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};

export const listReservationsQuery = z.object({
  ...pagination,
  status: z.enum(Object.values(ReservationStatus)).optional(),
});

export const listTicketsQuery = z.object({
  ...pagination,
  status: z.enum(Object.values(TicketStatus)).optional(),
});
