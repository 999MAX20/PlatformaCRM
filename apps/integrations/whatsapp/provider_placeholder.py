from apps.integrations.providers.whatsapp import (
    WhatsAppDialog360PlaceholderAdapter,
    WhatsAppMetaPlaceholderAdapter,
    WhatsAppTwilioPlaceholderAdapter,
)


AVAILABLE_WHATSAPP_PLACEHOLDERS = {
    "meta_cloud": WhatsAppMetaPlaceholderAdapter,
    "twilio": WhatsAppTwilioPlaceholderAdapter,
    "360dialog": WhatsAppDialog360PlaceholderAdapter,
}
