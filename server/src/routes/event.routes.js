import { Router } from 'express';
import { optionalAuth, requireAuth, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { Roles } from '../models/index.js';
import * as ctrl from '../controllers/event.controller.js';
import {
  createEventBody,
  listEventsQuery,
  listManagedEventsQuery,
  updateEventBody,
} from '../validators/event.schemas.js';
import { idParam } from '../validators/reservation.schemas.js';

const router = Router();
const managers = [requireAuth, requireRole(Roles.ORGANIZER, Roles.ADMIN)];
const params = idParam('id');

// Public
router.get('/', validate({ query: listEventsQuery }), ctrl.list);

// Organizer (own events) / admin. Declared before /:id, otherwise "mine" would be read as an id.
router.get('/mine', ...managers, validate({ query: listManagedEventsQuery }), ctrl.listManaged);

router.get('/:id', optionalAuth, validate({ params }), ctrl.getOne);

router.post('/', ...managers, validate({ body: createEventBody }), ctrl.create);
router.patch('/:id', ...managers, validate({ params, body: updateEventBody }), ctrl.update);
router.post('/:id/publish', ...managers, validate({ params }), ctrl.publish);
router.post('/:id/cancel', ...managers, validate({ params }), ctrl.cancel);

export default router;
