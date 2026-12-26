export { ShowtimeAttendeesPage } from './ShowtimeAttendeesPage.jsx';
export { StaffCheckInPage } from './StaffCheckInPage.jsx';
export {
  ATTENDEE_STATUS_OPTIONS,
  fetchShowtimeAttendees,
  getStaffCheckInErrorInfo,
  getTicketStatusMeta,
  resolveStaffSessionId,
  showtimeIdSchema,
  staffCheckInQueryKeys,
  staffCheckInSchema,
  submitStaffCheckIn,
} from './staff-check-in.api.js';

export const staffCheckInRoutes = [
  {
    path: 'staff/check-ins',
    lazy: async () => ({ Component: (await import('./StaffCheckInPage.jsx')).StaffCheckInPage }),
  },
  {
    path: 'staff/showtimes/:showtimeId/attendees',
    lazy: async () => ({
      Component: (await import('./ShowtimeAttendeesPage.jsx')).ShowtimeAttendeesPage,
    }),
  },
];
