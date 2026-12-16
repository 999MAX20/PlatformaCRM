from celery import shared_task

from apps.bots.outbound_delivery import deliver_outbound_message, process_due_outbound_messages


@shared_task(name="bots.process_due_inbound_batches", queue="integrations")
def process_due_inbound_batches_task():
    from apps.bots.inbound_batching import process_due_batches
    from apps.core.inbox_scheduler import record_poll
    result = {"processed": sum(result is not None for result in process_due_batches())}
    record_poll("inbound-message-batches", "completed")
    return result


@shared_task(name="bots.resume_answered_handoffs", queue="default")
def resume_answered_handoffs_task(limit=100):
    # Old jobs may still be in the broker during rollout.
    return {"resumed": 0}


@shared_task(bind=True, name="bots.process_outbound_message", queue="integrations")
def process_outbound_message_task(self, message_id):
    message = deliver_outbound_message(message_id)
    return {
        "message_id": message_id,
        "status": message.status if message else "missing",
    }


@shared_task(bind=True, name="bots.process_due_outbound_messages", queue="integrations")
def process_due_outbound_messages_task(self, limit=100):
    messages = process_due_outbound_messages(limit=limit)
    return {
        "processed": len(messages),
        "message_ids": [message.id for message in messages if message is not None],
    }
