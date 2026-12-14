"""English edition for review by the clinic."""

from . import Profile


HEADER = (
    "{{clinic.name}} · {{branch.name}}\n"
    "Patient — {{patient.full_name}}\n"
    "Date of birth — {{patient.date_of_birth}}    Age at examination — {{patient.age}}\n"
    "IIN — {{patient.iin}}    Medical record no. {{record.number}}\n"
    "Dentist — {{doctor.full_name}}    Examination started — {{encounter.started_local}}\n"
    "Service booked — {{appointment.service}}"
)
CONTEXT = ("Findings from this examination",
           "Diagnosis — {{clinical.diagnosis}}\nTreatment plan — {{clinical.care_plan}}\n"
           "The plan may include future stages. This decision covers only the care specified below.")
HEADINGS = ("Purpose and expected benefit", "What the procedure involves", "Risks and limitations",
            "Other options", "What may happen if care is delayed or declined", "Follow-up and aftercare")
DISCUSSION = "Individual risks, patient questions and the dentist’s answers"
CHOICE = ("Making a choice",
          "Before deciding, you may ask about the diagnosis, outlook, cost, benefits and risks of each option, ask questions "
          "or seek another opinion. Tell the dentist about medicines, allergies and relevant changes to your health. Changes "
          "in the proposed care and their implications are discussed separately. You may decline the proposed care or say "
          "that you wish to withdraw consent. The dentist will explain the consequences and how to stop safely.")
DECISION = ("Decision of the patient or legal representative",
            "If I agree, my signature confirms that I voluntarily choose the care specified above within the agreed scope. "
            "I understand the explanation, possible complications, alternatives and consequences of declining care. "
            "I have had the opportunity to ask questions and receive answers. A refusal and its explained consequences "
            "are recorded separately.\n"
            "Representative’s full name and authority, if applicable ____________________\n"
            "Patient or representative ____________________    Date and time ____________________\n"
            "Dentist ____________________    Date and time ____________________")

PROFILES = {
    "general": Profile(
        "Proposed consultation, examination and area to be examined",
        "The consultation aims to identify the reason for the visit, assess the teeth, gums and lining of the mouth, "
        "look for signs of disease and discuss next steps. This decision covers a discussion and a routine examination.",
        "The dentist asks about symptoms, medical history, medicines and previous treatment. The dentist examines the mouth "
        "under a light with a dental mirror, checks how the teeth meet and may gently check sensitive areas. The findings "
        "and possible next steps are discussed with you.",
        "Touching sore areas may cause temporary discomfort or sensitivity. Inflamed gums may bleed and the examination "
        "may trigger gagging. A routine examination may miss changes between teeth or within the bone.",
        "You can discuss examining only the area of concern, arranging several shorter visits or seeing another clinician. "
        "A limited examination gives less information about other areas.",
        "The cause of symptoms may remain unclear. Disease can progress without pain and more complex treatment may "
        "be needed later.",
        "If imaging, anaesthesia or treatment is suggested, the dentist will discuss the reasons and risks separately. "
        "This decision alone does not authorise these procedures.",
    ),
    "caries": Profile(
        "FDI tooth numbers, surfaces and proposed restoration",
        "The aim is to control decay, preserve healthy tissue where possible and restore the shape, contacts and chewing "
        "function of the tooth. The depth of the decay affects the outlook.",
        "The dentist keeps the tooth dry, removes affected tissue as needed and prepares the cavity. In a deep cavity, "
        "the approach depends on how close the decay is to the pulp, which contains nerves and blood vessels. The dentist "
        "places the agreed material, checks the bite and finishes and polishes the restoration.",
        "Sensitivity to cold or pressure, pain on biting, chipping, wear, loss of the filling or further decay can occur. "
        "Deep decay may expose or inflame the pulp. Pulp or root canal treatment may then need a separate decision.",
        "Early changes without a cavity may be managed with preventive care and monitoring. An inlay, onlay or crown "
        "may be considered when much of the tooth is missing. The choice depends on the remaining tissue and biting forces.",
        "The cavity may enlarge and decay may reach the pulp. Pain, infection or fracture may follow, and root canal "
        "treatment or removal of the tooth may become necessary.",
        "Contact the dentist if the filling interferes with the bite, pain increases, swelling develops or the restoration "
        "chips. Attend the agreed review and discuss prevention of new decay.",
    ),
    "hygiene": Profile(
        "Areas, cleaning techniques and any polishing agreed for this visit",
        "Professional cleaning removes plaque, calculus and surface stains that are difficult to remove at home. "
        "It can help reduce gum inflammation. It does not change the natural colour of the tooth.",
        "The dentist checks the gums and restorations and discusses sensitive areas. Deposits are removed using suitable "
        "hand or powered instruments. Selected surfaces may be polished. The dentist demonstrates ways of cleaning "
        "along the gum line and between teeth.",
        "Gums may be tender or bleed and teeth may be briefly sensitive to cold. Gaps or exposed roots previously hidden "
        "by deposits or swelling may become more noticeable. Some deep deposits require further periodontal treatment.",
        "Options include several shorter visits, hand instruments for selected areas and individual home care advice. "
        "Established calculus is difficult to remove by brushing alone.",
        "Plaque and calculus may build up and gum bleeding, inflammation or bad breath may persist. Existing gum disease "
        "may progress.",
        "Follow the agreed home care routine and review schedule. Contact the dentist if bleeding continues, sensitivity "
        "is severe or swelling appears.",
    ),
    "surgery": Profile(
        "Tooth or site, side, exact operation and agreed extent",
        "The operation aims to address the specific problem discussed with the surgeon, for example a tooth that cannot "
        "be restored or a local source of inflammation. The benefit depends on the diagnosis and the site.",
        "The surgeon checks the site and relevant imaging and discusses pain control. Access may require a gum incision, "
        "removal of a small amount of bone or division of a tooth. The area is cleaned, bleeding is controlled and sutures "
        "may be placed. Further procedures require a separate discussion.",
        "Pain, swelling, bruising, bleeding, restricted mouth opening, infection and delayed healing are possible. "
        "After extraction the socket can become painful. Nearby teeth or restorations may be affected. Depending on the site, "
        "there is a risk of altered sensation, sometimes lasting, or an opening into the sinus.",
        "The surgeon will discuss whether the tooth can be retained with restorative, root canal or gum treatment. "
        "In selected cases observation or assessment by another specialist is possible.",
        "Pain or inflammation may persist or worsen and infection can spread. A delayed operation may be more complex. "
        "The consequences depend on the original condition.",
        "Follow the written wound care and review instructions. Contact the clinic promptly about continuing bleeding, "
        "worsening pain, fever or increasing swelling. Seek emergency help for difficulty swallowing or breathing.",
    ),
    "implantation": Profile(
        "Implant sites and number, surgical stage and any separately agreed additional procedures",
        "An implant is placed in the jaw to support a future restoration. The aim is to restore function and appearance. "
        "Healing, bone support, health and maintenance influence the result. Integration and lifespan cannot be guaranteed.",
        "After assessment and planning, the surgeon prepares the site, places the implant and manages the wound. Healing "
        "and stability are reviewed before fitting the final restoration. Bone grafting, sinus procedures and later "
        "prosthetic stages each require their own discussion.",
        "Possible risks include pain, bleeding, infection, injury to nearby roots, nerves or the sinus, altered sensation "
        "and failure of the implant to integrate. Later problems include inflammation, bone loss, loose or broken parts "
        "and loss of the implant. Removal or further treatment may be necessary.",
        "Alternatives may include a bridge, a removable denture, retaining a suitable tooth or leaving a space. "
        "They differ in effects on adjacent teeth, maintenance, cost and expected function.",
        "The gap may remain and chewing may be affected. Bone and tooth positions may change, which can affect later "
        "treatment. A decision to wait can include agreed monitoring.",
        "Follow wound care instructions, keep the area clean as advised and attend reviews. Tell the dentist about "
        "increasing pain, swelling, discharge, altered sensation or movement of the implant or restoration.",
    ),
    "orthodontics": Profile(
        "Treatment goal, arches, appliance, stage and expected retention plan",
        "The aim is to move teeth gradually and improve alignment and the way they meet. Growth, the response of the "
        "tissues and use of the appliance influence the result and duration.",
        "The orthodontist plans movement after an assessment, fits the agreed appliance or provides aligners and monitors "
        "progress at regular visits. A retainer helps maintain the result. Removing teeth, reshaping enamel or surgery "
        "requires separate discussion.",
        "Soreness, mouth ulcers, appliance breakage, enamel marks, decay, gum inflammation or recession, root shortening "
        "and changes in pulp health may occur. Treatment may take longer than expected. Teeth can move again after treatment.",
        "Discuss other appliances, limited correction, monitoring or keeping the current position. Suitability depends "
        "on the bite, gum and bone support and treatment goals.",
        "The current alignment or bite may persist. Difficulties with cleaning or function may continue. Growth and changes "
        "in tooth position may affect which options are available later.",
        "Clean carefully around appliances, follow the wear schedule and attend adjustment and retention visits. Contact "
        "the orthodontist if the appliance breaks, causes injury or no longer fits.",
    ),
    "prosthetics": Profile(
        "Teeth or gaps, type of restoration, material, supports and stage",
        "The restoration is intended to replace missing tooth tissue or teeth, support chewing and improve appearance "
        "or speech. The result depends on supporting teeth, gums, bone and adaptation.",
        "The dentist assesses the supports and bite. Some designs require irreversible removal of tooth tissue. "
        "Impressions or scans, temporary restorations, trial fittings and adjustments may be needed before final placement "
        "or delivery of a removable denture.",
        "Sensitivity, pulp problems, discomfort, pressure sores and changes in speech or chewing may occur. Shade or "
        "shape may differ from expectations. A restoration can chip, loosen, wear or fracture. Supporting teeth can develop "
        "decay or gum disease and the restoration may need repair or replacement.",
        "Depending on the remaining teeth, options include a direct restoration, a different fixed or removable design, "
        "an implant-supported restoration or leaving the space under review.",
        "A weakened tooth may break, a gap may affect chewing and nearby teeth may move. Later changes to the tissues "
        "can affect the design and complexity of treatment.",
        "Ask how to clean the restoration and attend the planned checks. Report persistent soreness, a change in bite, "
        "looseness or a fracture. Adjustments may be needed as the mouth changes.",
    ),
    "endodontics": Profile(
        "FDI tooth number, first treatment or retreatment and proposed stage",
        "Root canal treatment aims to remove inflamed or infected pulp tissue, reduce infection and save a restorable "
        "tooth. Healing depends on the condition of the tooth and tissues around the root.",
        "The dentist isolates the tooth, opens it, locates the canals, cleans and shapes them and uses rinsing solutions. "
        "Medication and a temporary filling may be used between appointments. The canals are sealed and the tooth needs "
        "a suitable final restoration.",
        "Pain, swelling or persistent infection can occur. A canal may be inaccessible or missed. An instrument may break "
        "or the root may be perforated. Fluid or filling material can pass beyond the root. A fracture may be found. "
        "Retreatment, surgery or removal of the tooth may be needed.",
        "Depending on the condition, options include treatment to preserve part of the pulp, referral to an endodontist, "
        "retreatment or extraction with a separate discussion of replacement.",
        "Pain may subside while infection persists. Infection can spread to the bone and surrounding tissues and may "
        "cause an abscess or loss of the tooth.",
        "Complete the final restoration and attend the agreed review. Contact the dentist if the temporary filling comes "
        "out, pain gets worse or swelling develops.",
    ),
    "periodontics": Profile(
        "Teeth or gum areas and type of periodontal treatment",
        "The aim is to reduce inflammation in the gums and supporting tissues, reduce pocket depths and slow further loss "
        "of support. Previously lost tissue may not return.",
        "The dentist checks bleeding, pocket depths and tooth mobility, removes deposits above and below the gums and "
        "cleans root surfaces. Treatment may be divided between visits. Measurements are repeated after healing. "
        "Any need for surgery is discussed separately.",
        "Soreness, bleeding and root sensitivity can occur. As swelling settles, gums may shrink and teeth can look longer "
        "or gaps wider. Deep pockets or mobility may remain. Additional treatment may be needed.",
        "Options include staged cleaning, specialist assessment and, in selected cases, surgery. Home care is important "
        "but may not remove deeper deposits.",
        "Inflammation can progress with little pain. More bone support may be lost, teeth may loosen and an abscess "
        "or tooth loss may occur.",
        "Regular review, daily cleaning between the teeth and maintenance visits are important. Smoking and poorly "
        "controlled diabetes can affect healing. Contact the dentist if swelling or pain increases.",
    ),
    "whitening": Profile(
        "Area, whitening method, agent and agreed schedule",
        "Whitening lightens natural teeth for cosmetic reasons. Results depend on the cause of discolouration and the "
        "individual response. A particular shade, uniformity or duration cannot be guaranteed.",
        "The dentist checks the teeth and gums, records the starting shade and discusses options. For in-office treatment, "
        "the soft tissues are protected and the agent is applied to the teeth. For home treatment, the dentist checks "
        "the trays and explains how to use them. Only the agreed approach is covered.",
        "Cold sensitivity, irritated or temporarily pale gums and uneven colour may occur. Fillings, veneers, crowns "
        "and dentures do not lighten like natural teeth. Differences may become more visible. Replacing restorations "
        "requires a separate decision.",
        "Options include professional cleaning for surface stains, another approach after assessing the cause of the colour "
        "change, or keeping the current shade.",
        "Declining purely cosmetic whitening leaves the current shade and does not itself harm the teeth. Unusual darkening "
        "of a single tooth should be assessed regardless of the choice about whitening.",
        "Follow the agreed schedule and do not extend exposure on your own. Stop using the agent and contact the dentist "
        "if significant sensitivity or irritation develops.",
    ),
    "medication": Profile(
        "Medicine, indication, dose, route and duration",
        "The benefit of a particular medicine depends on the reason for using it. The dentist explains the expected effect, "
        "when to assess it and important limitations. Consent for one medicine does not cover other prescriptions.",
        "Before use, the dentist asks about previous reactions, health conditions, other medicines and pregnancy or "
        "breastfeeding where relevant. The name, formulation, dose, route and duration are discussed. The prescription "
        "and medicine instructions are provided separately.",
        "Side effects depend on the medicine and how it is given. Irritation, nausea, dizziness, rashes and allergic "
        "reactions, including severe reactions, are possible. Other medicines may affect the response. The dentist should "
        "record significant risks specific to this medicine.",
        "Depending on the indication and contraindications, options may include another medicine, formulation or route, "
        "a non-drug approach or postponement of the procedure.",
        "Symptoms may persist or treatment may be less effective. A procedure that requires this medicine for safe care "
        "may need to be postponed or changed. The consequences depend on the reason for use.",
        "Report unexpected reactions and tell the dentist what was used and when. Seek emergency help for difficulty "
        "breathing or rapidly increasing swelling of the face or tongue. Discuss changes to the prescription with the clinician.",
    ),
}
