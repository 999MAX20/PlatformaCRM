from rest_framework.exceptions import ValidationError


CONTENT_KEY = "form_058_child_exam"
FIELD_LIMIT = 2000
TITLE = "План обследования ребенка на стоматологическом приеме"
SECTIONS = (
    ("I. Внешний осмотр", (
        ("posture", "1. Осанка"),
        ("face", "2. Лицо"),
        ("habits", "3. Вредные привычки"),
    )),
    ("II. Изучение функций", (
        ("breathing", "1. Дыхание"),
        ("chewing", "2. Жевание"),
        ("swallowing", "3. Глотание"),
        ("speech", "4. Речь"),
        ("lip_closure", "5. Смыкание губ"),
    )),
    ("III. Стоматологический статус", (
        ("lymph_nodes", "1. Регионарные лимфоузлы"),
        ("perioral_area", "2. Приротовая область"),
        ("oral_vestibule", "3. Преддверие полости рта"),
        ("lip_frenulum", "4. Уздечка и губы"),
        ("tongue_frenulum", "5. Уздечка языка"),
        ("oral_mucosa", "6. Слизистая полости рта"),
        ("gingival_margin", "7. Десневой край"),
        ("tongue", "8. Язык"),
        ("dental_arch_shape", "9. Форма зубного ряда"),
        ("jaw_condition", "10. Состояние челюстей"),
        ("jaw_relationship", "11. Соотношение челюстей"),
        ("tooth_position", "12. Аномальное положение зубов"),
        ("tooth_eruption", "13. Прорезывание зубов"),
        ("tooth_tissues_color", "14. Состояние тканей зуба, цвет"),
        ("tooth_shape", "15. Форма зуба"),
        ("noncarious_lesions", "16. Некариозные поражения"),
        ("demineralization", "17. Очаги деминерализации"),
        ("caries_kp", "18. Интенсивность кариеса (КП)"),
        ("caries_kpu", "18. Интенсивность кариеса (КПУ)"),
        ("hygiene_index", "19. Гигиеническое состояние полости рта (ГИ)"),
        ("health_group", "20. Стоматическая группа здоровья"),
        ("dental_followup_group", "21. Стоматологическая диспансерная группа"),
    )),
)

FIELDS = frozenset(key for _, fields in SECTIONS for key, _ in fields)


def validate_child_exam(exam):
    if (not isinstance(exam, dict) or not exam or exam.keys() - FIELDS
            or any(not isinstance(value, str) or not value.strip() or len(value) > FIELD_LIMIT
                   for value in exam.values())):
        raise ValidationError({"content": "Provide supported 058 child examination fields with up to 2000 characters each."})
    return dict(exam)
