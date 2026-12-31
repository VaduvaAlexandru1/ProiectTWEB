import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import authRoutes from './routes/auth.routes.js';
import eventRoutes from './routes/event.routes.js';
import { eventReservationsRouter, reservationsRouter, ticketsRouter } from './routes/reservation.routes.js';
import { adminAuditRouter, ticketHistoryRouter } from './routes/audit.routes.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

/** Builds the Express app (no listen) so tests can mount it with supertest. */
export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: env.corsOrigin, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

  app.use('/api/auth', authRoutes);
  app.use('/api/events/:eventId/reservations', eventReservationsRouter);
  app.use('/api/events', eventRoutes);
  app.use('/api/reservations', reservationsRouter);
  app.use('/api/tickets', ticketsRouter);
  app.use('/api/admin/audit', adminAuditRouter);
  app.use('/api/tickets', ticketHistoryRouter); // GET /api/tickets/:id/history

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
