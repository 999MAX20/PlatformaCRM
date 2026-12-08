from rest_framework import serializers
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.ai_core.formy_inbox_schedule import assert_inbox_schedule_access, schedule_payload, set_inbox_schedule
from apps.notifications.personal_selectors import personal_business


class InboxScheduleInput(serializers.Serializer):
    enabled = serializers.BooleanField()
    local_time = serializers.TimeField(input_formats=["%H:%M"])


class FormyInboxScheduleView(APIView):
    permission_classes = [IsAuthenticated]

    def _business(self, request):
        pk = serializers.IntegerField(min_value=1).run_validation(request.query_params.get("business"))
        return personal_business(actor=request.user, business_id=pk)

    def get(self, request):
        business = self._business(request)
        assert_inbox_schedule_access(business, request.user)
        return Response(schedule_payload(business, request.user), headers={"Cache-Control": "no-store"})

    def put(self, request):
        business = self._business(request)
        data = InboxScheduleInput(data=request.data)
        data.is_valid(raise_exception=True)
        return Response(set_inbox_schedule(business, request.user, **data.validated_data), headers={"Cache-Control": "no-store"})
