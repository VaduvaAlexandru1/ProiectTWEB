import * as service from '../services/eventService.js';

export async function list(req, res, next) {
  try {
    res.json(await service.listPublishedEvents(req.valid.query));
  } catch (err) {
    next(err);
  }
}

export async function listManaged(req, res, next) {
  try {
    res.json(await service.listManagedEvents({ user: req.user, ...req.valid.query }));
  } catch (err) {
    next(err);
  }
}

export async function getOne(req, res, next) {
  try {
    res.json({ event: await service.getEvent({ user: req.user, eventId: req.valid.params.id }) });
  } catch (err) {
    next(err);
  }
}

export async function create(req, res, next) {
  try {
    res.status(201).json({ event: await service.createEvent({ user: req.user, data: req.valid.body }) });
  } catch (err) {
    next(err);
  }
}

export async function update(req, res, next) {
  try {
    const event = await service.updateEvent({
      user: req.user,
      eventId: req.valid.params.id,
      changes: req.valid.body,
    });
    res.json({ event });
  } catch (err) {
    next(err);
  }
}

export async function publish(req, res, next) {
  try {
    res.json({ event: await service.publishEvent({ user: req.user, eventId: req.valid.params.id }) });
  } catch (err) {
    next(err);
  }
}

export async function cancel(req, res, next) {
  try {
    res.json({ event: await service.cancelEvent({ user: req.user, eventId: req.valid.params.id }) });
  } catch (err) {
    next(err);
  }
}
