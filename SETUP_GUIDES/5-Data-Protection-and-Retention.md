# Data Protection, Retention & Deletion Procedures (Pre-Launch Operational Guide)

> **Important Notice:** This document establishes operational procedures and highlights legal/technical prerequisites. It does **not** constitute legal advice and does **not** certify GDPR compliance. Legal review by a qualified German/EU data protection officer (Datenschutzbeauftragter) or attorney is required before handling live patient health data.

## 1. Categories of Personal & Special-Category Data Processed
- **Identity & Contact Data:** First name, last name, date of birth, email address, telephone number, street address, city.
- **Health Data (GDPR Art. 9 Special Category):** Appointment reason/symptoms (`appointmentDetails`), patient status (`new`/`returning`), insurance type (`public`/`private`), appointment schedule.
- **Storage Locations:**
  1. **Supabase Auth:** Patient email, hashed password, and profile metadata (`user_metadata`).
  2. **Google Sheets:** Full booking ledger (columns A–P).
  3. **Google Calendar:** Appointment summary, schedule, contact info, and reason snippet.
  4. **Gmail (SMTP):** Transactional confirmation/reschedule emails (sent unencrypted over standard SMTP/TLS transport; subject to recipient mail provider security).

## 2. Recommended Retention Schedule (Subject to Clinic Owner & Legal Approval)
- **German Medical Documentation Requirement (§ 630f BGB):** Treatment documentation for German healthcare operations typically requires **10-year retention** unless longer statutory periods apply. Note that a raw Google Sheet is **not** a certified GoBD / medical EHR archive; clinical treatment notes should be maintained in a dedicated compliant medical record system, and the web booking sheet should hold only minimal scheduling data.
- **Cancelled / Unattended Booking Requests:** Review and purge or anonymize after **90 days** (unless legally required to retain for billing/dispute resolution).
- **Inactive Portal Accounts:** Notify and review accounts inactive for **24 months**.
- **Calendar Events:** Remove patient medical descriptions from Google Calendar (keep only minimal appointment reference) or archive/purge older events on a quarterly schedule.

## 3. Data Subject Access & Deletion Procedure (GDPR Art. 15 & Art. 17)
When a patient requests access to, rectification of, or erasure of their data (subject to statutory medical retention obligations):
1. **Verify Identity:** Confirm the requester's identity before disclosing or deleting any record.
2. **Supabase Auth:** Locate user in Supabase Dashboard → Authentication → Users → export metadata or delete user account.
3. **Google Sheets:** Filter by patient email; either export rows (Art. 15) or erase/anonymize non-retained rows (Art. 17) while logging the erasure date in an internal compliance register.
4. **Google Calendar:** Search by patient email/name and remove matching future/non-retained events.
5. **Email Inbox:** Search clinic Gmail sent/received folders for the patient's email and archive/purge according to statutory retention rules.

## 4. Pre-Launch GDPR Prerequisites (Clinic Owner Action Required)
- Publish legally reviewed **Datenschutzerklärung (Privacy Policy)** and **Impressum** (German DDG § 5) linked from the footer and registration/booking pages.
- Add explicit **GDPR Art. 9(2)(a) consent** / privacy acknowledgement checkbox before collecting health reasons on `/book` and `/register`.
- Execute **Data Processing Agreements (AVV / DPA)** with Google Workspace/Cloud, Supabase, and the hosting provider (Vercel/Render), and verify EU data residency (Frankfurt region).
- Minimize health details stored in Google Calendar descriptions and unencrypted email bodies before official opening.
- Migrate mock payment handling to a verified PCI-DSS compliant processor (e.g., Paystack hosted checkout) before accepting real patients.
