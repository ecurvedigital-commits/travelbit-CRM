/**
 * Record-level scoping. Consultants only ever see enquiries assigned to them
 * (and bookings / quotations / customers that hang off those). This is applied
 * in the query, so hidden records are never returned – not just hidden in the UI.
 */
import type { Request } from 'express';
import type { Prisma } from '@prisma/client';
import { forbidden, notFound } from '../lib/http';
import { prisma } from '../lib/prisma';

export function enquiryScope(req: Request): Prisma.EnquiryWhereInput {
  const u = req.user!;
  if (u.permissions.has('enquiry.read.all')) return { deletedAt: null };
  if (u.permissions.has('enquiry.read.own')) return { deletedAt: null, assignedToId: u.id };
  throw forbidden();
}

export function bookingScope(req: Request): Prisma.BookingWhereInput {
  const u = req.user!;
  if (u.role === 'CONSULTANT') return { deletedAt: null, OR: [{ consultantId: u.id }, { enquiry: { assignedToId: u.id } }] };
  if (u.permissions.has('booking.read')) return { deletedAt: null };
  throw forbidden();
}

export function customerScope(req: Request): Prisma.CustomerWhereInput {
  const u = req.user!;
  if (u.role === 'CONSULTANT')
    return { deletedAt: null, OR: [{ enquiries: { some: { assignedToId: u.id, deletedAt: null } } }, { bookings: { some: { consultantId: u.id } } }] };
  if (u.permissions.has('customer.read')) return { deletedAt: null };
  throw forbidden();
}

export async function assertEnquiryAccess(req: Request, enquiryId: string) {
  const e = await prisma.enquiry.findFirst({ where: { id: enquiryId, ...enquiryScope(req) } });
  if (!e) throw notFound('Enquiry');
  return e;
}

export async function assertBookingAccess(req: Request, bookingId: string) {
  const b = await prisma.booking.findFirst({ where: { id: bookingId, ...bookingScope(req) } });
  if (!b) throw notFound('Booking');
  return b;
}

export async function assertCustomerAccess(req: Request, customerId: string) {
  const c = await prisma.customer.findFirst({ where: { id: customerId, ...customerScope(req) } });
  if (!c) throw notFound('Customer');
  return c;
}
