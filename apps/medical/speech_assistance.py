import json
from urllib import error
from django.conf import settings
from django.core import signing
from apps.ai_core.providers import elevenlabs_speech
from apps.ai_core.providers.base import AIProviderError
from apps.ai_core.speech import validate_audio, _transcript
from .assistance import _access, MedicalAssistanceUnavailable, TOOTH_OBSERVATION_FIELD
from .identity_crypto import medical_request_digest


def medical_speech_policy(business_id):
    policy=getattr(settings,"MEDICAL_SPEECH_POLICY",{})
    if (not isinstance(policy,dict) or not isinstance(policy.get("business_ids"),list) or
        business_id not in policy["business_ids"] or policy.get("approved") is not True or
        not policy.get("approval_reference") or not policy.get("processing_location") or
        policy.get("training") is not False or policy.get("retention_seconds")!=0):
        raise MedicalAssistanceUnavailable()
    provider = policy.get("provider")
    if provider == "elevenlabs":
        allowed = (policy.get("model") == elevenlabs_speech.DIAGNOSTIC_MODEL_ID
                   and policy.get("endpoint") == elevenlabs_speech.TRANSCRIPTION_URL)
    elif provider == "speechkit":
        try:
            from apps.ai_core.providers import speechkit
        except ImportError:
            raise MedicalAssistanceUnavailable() from None
        allowed = (policy.get("model") == speechkit.DIAGNOSTIC_MODEL_ID
                   and policy.get("endpoint") == speechkit.ENDPOINT
                   and policy.get("processing_location") == "KZ"
                   and bool(settings.MEDICAL_SPEECHKIT_API_KEY))
    else:
        allowed = False
    if not allowed:
        raise MedicalAssistanceUnavailable()
    return policy


def transcribe_medical_audio(content,language,*,numbers_format="words"):
    try:
        call=elevenlabs_speech.build_request(content,language,keyterms=(),numbers_format=numbers_format)
        with elevenlabs_speech.open_request(call,timeout=20) as response:
            raw=response.read(65537)
            if len(raw)>65536:
                raise AIProviderError()
            result=json.loads(raw)
        # Medical dictation must not run phone normalization or the CRM command planner.
        return _transcript(result,"/v1/speech-to-text")
    except (AIProviderError,error.URLError,OSError,ValueError,UnicodeError):
        raise MedicalAssistanceUnavailable() from None


def suggest_dictation(*,actor,business_id,patient_id,encounter_id,field,expected_revision,text,audio,language,participation_id=None,appointment_id=None,order_id=None,expected_order_revision=None,expected_patient_revision=None,tooth=None):
    from rest_framework.exceptions import ValidationError
    if not isinstance(text,str) or len(text)>8000 or language not in ("ru","kk","auto"):
        raise ValidationError({"text":"Select the current field and language."})
    if field == TOOTH_OBSERVATION_FIELD and text:
        raise ValidationError({"text":"Start a new odontogram observation before dictating."})
    scope=dict(business_id=business_id,patient_id=patient_id,encounter_id=encounter_id,participation_id=participation_id)
    scope.update({key:value for key,value in dict(appointment_id=appointment_id,order_id=order_id,expected_order_revision=expected_order_revision,expected_patient_revision=expected_patient_revision).items() if value is not None})
    binding=_access(actor,scope,field,expected_revision,tooth=tooth)
    policy=medical_speech_policy(business_id)
    validate_audio(audio)
    if policy["provider"] == "speechkit":
        from apps.ai_core.providers import speechkit
        try:
            result = speechkit.recognize_clinical(audio, language, normalize_numbers=field == TOOTH_OBSERVATION_FIELD)
            transcript = _transcript(result, "speechkit")
        except (AIProviderError, OSError, ValueError):
            raise MedicalAssistanceUnavailable() from None
    elif field == TOOTH_OBSERVATION_FIELD:
        transcript = transcribe_medical_audio(audio, language, numbers_format="digits")
    else:
        transcript = transcribe_medical_audio(audio, language)
    _access(actor,scope,field,expected_revision,tooth=tooth)
    if medical_speech_policy(business_id)!=policy or not isinstance(transcript,str) or not transcript.strip() or len(transcript)>4000:
        raise MedicalAssistanceUnavailable()
    output=(text.rstrip()+"\n" if text.strip() else "")+transcript.strip()
    if len(output)>12000:
        raise MedicalAssistanceUnavailable()
    binding.update(mode="dictation",input_digest=medical_request_digest({"text":text},business_id=business_id),
        output_digest=medical_request_digest({"text":output},business_id=business_id),provider=policy["provider"],
        model=policy["model"],policy_digest=medical_request_digest(policy,business_id=business_id))
    return {"text":output,"receipt":signing.dumps(binding,salt="medical-assistance",compress=True),"field":field,"revision":expected_revision}
