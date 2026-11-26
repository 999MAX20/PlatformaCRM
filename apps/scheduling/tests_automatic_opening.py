from datetime import time

from django.test import TestCase
from apps.activities.models import ActivityEvent
from apps.core.models import AuditLog
from apps.notifications.models import Notification
from apps.scheduling.models import Appointment, ScheduleException, WorkingHours
from apps.businesses.models import Business, BusinessMember
from apps.accounts.models import User
from apps.branches import tests_formy_schedule_guidance as guidance


class AutomaticOpeningIntersectionTests(TestCase):
    def setUp(self):
        guidance.FormyScheduleGuidanceTests.setUp(self)
        self.branch.uses_business_defaults = True
        self.branch.save(update_fields=['uses_business_defaults'])
        self.opening = WorkingHours.objects.create(business=self.business, weekday=0, start_time=time(9), end_time=time(19))
        self.shift = WorkingHours.objects.create(business=self.business, resource=self.staff, weekday=0, start_time=time(8), end_time=time(20))

    def slots(self):
        return guidance.FormyScheduleGuidanceTests.slots(self)

    def book(self, clock, **changes):
        payload = {'business': self.business.pk, 'service': self.service.pk, 'resource': self.staff.pk,
                   'client': self.client_record.pk, 'start_at': f'2030-01-07T{clock}:00+05:00'}
        payload.update(changes)
        return self.api.post('/api/appointments/', payload, format='json')

    def effects(self):
        return (Appointment.objects.count(), AuditLog.objects.count(), ActivityEvent.objects.count(), Notification.objects.count())

    def test_saved_wide_shift_slots_and_direct_create_use_same_intersection(self):
        response = self.api.patch(f'/api/working-hours/{self.shift.pk}/', {'start_time':'07:00','end_time':'21:00'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.shift.refresh_from_db()
        self.assertEqual((self.shift.start_time, self.shift.end_time), (time(7),time(21)))
        slots = self.slots()
        self.assertEqual(len(slots),20)
        self.assertEqual(slots[0]['start_at'][:16], '2030-01-07T04:00')
        before = self.effects()
        for clock in ['08:30','18:45','19:00']:
            result = self.book(clock)
            self.assertEqual(result.status_code,409,result.data)
            self.assertEqual(self.effects(),before)
        for clock in ['09:00','18:30']:
            result = self.book(clock)
            self.assertEqual(result.status_code,201,result.data)
        self.opening.refresh_from_db()
        self.assertEqual((self.opening.start_time,self.opening.end_time),(time(9),time(19)))

    def test_reschedule_rejects_outside_without_side_effects_and_allows_inside(self):
        created = self.book('10:00')
        self.assertEqual(created.status_code,201,created.data)
        appointment=Appointment.objects.get(pk=created.data['id'])
        before=self.effects()
        original=appointment.start_at
        for clock in ['08:00','19:00']:
            response=self.api.post(f'/api/appointments/{appointment.pk}/reschedule/',{'start_at':f'2030-01-07T{clock}:00+05:00','reason':'Change time'},format='json')
            self.assertEqual(response.status_code,409,response.data)
            appointment.refresh_from_db()
            self.assertEqual(appointment.start_at,original)
            self.assertEqual(self.effects(),before)
        response=self.api.post(f'/api/appointments/{appointment.pk}/reschedule/',{'start_at':'2030-01-07T18:30:00+05:00','reason':'Change time'},format='json')
        self.assertEqual(response.status_code,200,response.data)

    def test_date_exception_intersects_opening_and_day_off_closes(self):
        exception=ScheduleException.objects.create(business=self.business,resource=self.staff,date='2030-01-07',start_time=time(7),end_time=time(21))
        self.assertEqual(len(self.slots()),20)
        exception.start_time=time(12);exception.end_time=time(14);exception.save()
        self.assertEqual(len(self.slots()),4)
        exception.is_day_off=True;exception.save()
        self.assertEqual(self.slots(),[])
        self.assertEqual(self.book('12:00').status_code,409)

    def test_closed_missing_and_disjoint_business_hours_offer_no_slots(self):
        for opening_start,opening_end,closed in [(time(9),time(19),True),(time(6),time(7),False)]:
            self.opening.start_time=opening_start;self.opening.end_time=opening_end;self.opening.is_day_off=closed;self.opening.save()
            self.assertEqual(self.slots(),[])
            self.assertEqual(self.book('10:00').status_code,409)
        self.opening.delete()
        self.assertEqual(self.slots(),[])
        self.assertEqual(self.book('10:00').status_code,409)

    def test_missing_specialist_shift_uses_opening_and_foreign_rows_do_not_expand(self):
        self.shift.delete()
        self.assertEqual(len(self.slots()),20)
        other=User.objects.create_user(username='other-hours')
        business=Business.objects.create(owner=other,name='Other',slug='other-hours')
        WorkingHours.objects.create(business=business,weekday=0,start_time=time(1),end_time=time(23))
        self.assertEqual(len(self.slots()),20)
        self.api.force_authenticate(other)
        response=self.api.get('/api/appointments/available-slots/',{'business_id':self.business.pk,'resource_id':self.staff.pk,'service_id':self.service.pk,'date':'2030-01-07'})
        self.assertEqual(response.status_code,400,response.data)
        self.assertIn('Business is not available.',str(response.data))
        before=self.effects()
        self.assertIn(self.book('10:00').status_code,(400,403,404))
        self.assertEqual(self.effects(),before)

    def test_denied_role_cannot_change_shift_or_book(self):
        actor=User.objects.create_user(username='hours-denied')
        BusinessMember.objects.create(business=self.business,user=actor,role=BusinessMember.Roles.SPECIALIST)
        self.api.force_authenticate(actor)
        before=self.effects()
        response=self.api.patch(f'/api/working-hours/{self.shift.pk}/',{'start_time':'06:00'},format='json')
        self.assertIn(response.status_code,(403,404),response.data)
        self.assertIn(self.book('10:00').status_code,(403,404))
        self.assertEqual(self.effects(),before)
