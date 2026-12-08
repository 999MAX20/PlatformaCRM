import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('businesses', '0020_staff_position'),
        ('scheduling', '0021_appointment_booking_preparation'),
        ('services', '0003_management_room_options'),
    ]

    operations = [
        migrations.AddField(
            model_name='appointment',
            name='booking_first_visit',
            field=models.BooleanField(default=False),
        ),
        migrations.AddField(
            model_name='appointment',
            name='booking_reason',
            field=models.CharField(blank=True, default='', max_length=255),
        ),
        migrations.AddField(
            model_name='appointment',
            name='booking_source',
            field=models.CharField(blank=True, default='', max_length=255),
        ),
        migrations.AlterField(
            model_name='appointment',
            name='service',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='appointments', to='services.service'),
        ),
        migrations.CreateModel(
            name='DentalBookingOption',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('kind', models.CharField(choices=[('source', 'Source'), ('reason', 'Reason')], max_length=8)),
                ('label', models.CharField(max_length=255)),
                ('normalized_label', models.CharField(editable=False, max_length=765)),
                ('business', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, to='businesses.business')),
            ],
            options={
                'ordering': ['label', 'id'],
                'constraints': [models.UniqueConstraint(fields=('business', 'kind', 'normalized_label'), name='dental_booking_option_unique')],
            },
        ),
    ]
