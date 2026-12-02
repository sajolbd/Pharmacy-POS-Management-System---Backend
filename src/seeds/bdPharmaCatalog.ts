import { Types } from 'mongoose';
import { Medicine } from '../models/Medicine';
import { Supplier } from '../models/Purchase';

export interface BdCatalogMedicineSpec {
  name: string;
  genericName: string;
  strength: string;
  dosageForm: string;
  category: string;
  packSize: number;
  purchasePrice: number;
  sellingPrice: number;
  prescriptionRequired?: boolean;
  rackLocation?: string;
}

export interface BdCatalogCompanySpec {
  name: string;
  contactPerson: string;
  phone: string;
  address: string;
  paymentTermsDays: number;
  medicines: BdCatalogMedicineSpec[];
}

function m(
  name: string,
  genericName: string,
  strength: string,
  dosageForm: string,
  category: string,
  packSize: number,
  purchasePrice: number,
  sellingPrice: number,
  prescriptionRequired = false
): BdCatalogMedicineSpec {
  return {
    name,
    genericName,
    strength,
    dosageForm,
    category,
    packSize,
    purchasePrice,
    sellingPrice,
    prescriptionRequired,
  };
}

export const BD_PHARMA_CATALOG: BdCatalogCompanySpec[] = [
  {
    name: 'Square Pharmaceuticals PLC',
    contactPerson: 'Square Depot Sales Desk',
    phone: '+880 2-8833047',
    address: 'Square Centre, 48 Mohakhali C/A, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Seclo 20mg', 'Omeprazole', '20mg', 'Capsule', 'Gastric', 10, 4.8, 6.0),
      m('Seclo 40mg', 'Omeprazole', '40mg', 'Capsule', 'Gastric', 10, 7.2, 9.0),
      m('Ace 500mg', 'Paracetamol', '500mg', 'Tablet', 'Analgesic', 10, 0.96, 1.2),
      m('Ace Plus', 'Paracetamol + Caffeine', '500mg+65mg', 'Tablet', 'Analgesic', 10, 2.0, 2.5),
      m('Cef-3 200mg', 'Cefixime Trihydrate', '200mg', 'Capsule', 'Antibiotic', 14, 28.0, 35.0, true),
      m('Cef-3 400mg', 'Cefixime Trihydrate', '400mg', 'Capsule', 'Antibiotic', 7, 40.0, 50.0, true),
      m('Fexo 120mg', 'Fexofenadine HCl', '120mg', 'Tablet', 'Antihistamine', 10, 7.2, 9.0),
      m('Fexo 180mg', 'Fexofenadine HCl', '180mg', 'Tablet', 'Antihistamine', 10, 8.8, 11.0),
      m('Comet 500mg', 'Metformin HCl', '500mg', 'Tablet', 'Diabetes', 10, 3.2, 4.0, true),
      m('Zimax 500mg', 'Azithromycin', '500mg', 'Tablet', 'Antibiotic', 6, 28.0, 35.0, true),
      m('Alatrol 10mg', 'Cetirizine HCl', '10mg', 'Tablet', 'Antihistamine', 10, 2.4, 3.0),
      m('Neuro-B', 'Vitamin B1 + B6 + B12', '100/200/0.2mg', 'Tablet', 'Vitamin', 10, 8.0, 10.0),
    ],
  },
  {
    name: 'Incepta Pharmaceuticals Ltd.',
    contactPerson: 'Incepta Depot Desk',
    phone: '+880 2-8891688',
    address: '40 Shahid Tajuddin Ahmed Sarani, Tejgaon, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Pantonix 20mg', 'Pantoprazole', '20mg', 'Tablet', 'Gastric', 14, 5.6, 7.0),
      m('Pantonix 40mg', 'Pantoprazole', '40mg', 'Tablet', 'Gastric', 14, 8.0, 10.0),
      m('Osartil 50mg', 'Losartan Potassium', '50mg', 'Tablet', 'Cardiovascular', 10, 6.4, 8.0, true),
      m('Osartil Plus', 'Losartan + Hydrochlorothiazide', '50/12.5mg', 'Tablet', 'Cardiovascular', 10, 8.0, 10.0, true),
      m('Insulin Glargine Pen', 'Insulin Glargine', '100IU/ml', 'Injection', 'Diabetes', 1, 560.0, 690.0, true),
      m('Epitra 0.5mg', 'Clonazepam', '0.5mg', 'Tablet', 'Neurology', 10, 5.6, 7.0, true),
      m('Montair 10mg', 'Montelukast Sodium', '10mg', 'Tablet', 'Respiratory', 10, 12.8, 16.0),
      m('Atova 10mg', 'Atorvastatin', '10mg', 'Tablet', 'Cardiovascular', 10, 9.6, 12.0, true),
      m('Remuflam 100mg', 'Aceclofenac', '100mg', 'Tablet', 'Analgesic', 10, 3.6, 4.5),
      m('Panovir 400/100mg', 'Sofosbuvir + Velpatasvir', '400/100mg', 'Tablet', 'Antiviral', 28, 360.0, 450.0, true),
    ],
  },
  {
    name: 'Beximco Pharmaceuticals Ltd.',
    contactPerson: 'Beximco Distribution Desk',
    phone: '+880 2-58611001',
    address: '19 Dhanmondi R/A, Road 7, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Napa 500mg', 'Paracetamol', '500mg', 'Tablet', 'Analgesic', 10, 0.96, 1.2),
      m('Napa Extra', 'Paracetamol + Caffeine', '500mg+65mg', 'Tablet', 'Analgesic', 10, 2.0, 2.5),
      m('Napa Extend', 'Paracetamol SR', '665mg', 'Tablet', 'Analgesic', 12, 1.6, 2.0),
      m('Napa Syrup 60ml', 'Paracetamol', '120mg/5ml', 'Syrup', 'Pediatric', 1, 28.0, 35.0),
      m('Azithrocin 500mg', 'Azithromycin', '500mg', 'Tablet', 'Antibiotic', 6, 28.0, 35.0, true),
      m('Amdocal 5mg', 'Amlodipine Besylate', '5mg', 'Tablet', 'Cardiovascular', 10, 4.0, 5.0, true),
      m('Amdocal Plus', 'Amlodipine + Atenolol', '5mg+50mg', 'Tablet', 'Cardiovascular', 10, 6.0, 7.5, true),
      m('Bizoran 5/20mg', 'Amlodipine + Olmesartan', '5/20mg', 'Tablet', 'Cardiovascular', 10, 12.8, 16.0, true),
      m('Tryptin 10mg', 'Amitriptyline HCl', '10mg', 'Tablet', 'Neurology', 10, 1.6, 2.0, true),
      m('Progut 20mg', 'Omeprazole', '20mg', 'Capsule', 'Gastric', 10, 4.8, 6.0),
    ],
  },
  {
    name: 'Renata PLC',
    contactPerson: 'Renata Sales Desk',
    phone: '+880 2-8001450',
    address: 'Plot 1, Milk Vita Road, Mirpur-7, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Maxpro 20mg', 'Esomeprazole', '20mg', 'Tablet', 'Gastric', 14, 5.6, 7.0),
      m('Maxpro 40mg', 'Esomeprazole', '40mg', 'Tablet', 'Gastric', 14, 8.0, 10.0),
      m('Algin 50mg', 'Tiemonium Methylsulfate', '50mg', 'Tablet', 'Gastrointestinal', 10, 6.4, 8.0),
      m('Fenadin 120mg', 'Fexofenadine HCl', '120mg', 'Tablet', 'Antihistamine', 10, 7.2, 9.0),
      m('Fenadin 180mg', 'Fexofenadine HCl', '180mg', 'Tablet', 'Antihistamine', 10, 8.8, 11.0),
      m('Rolac 10mg', 'Ketorolac Tromethamine', '10mg', 'Tablet', 'Analgesic', 10, 9.6, 12.0, true),
      m('Neurobest', 'Vitamin B1 + B6 + B12', '100/200/0.2mg', 'Tablet', 'Vitamin', 10, 8.0, 10.0),
      m('Furocef 500mg', 'Cefuroxime Axetil', '500mg', 'Tablet', 'Antibiotic', 8, 36.0, 45.0, true),
      m('Omidon 10mg', 'Domperidone', '10mg', 'Tablet', 'Gastric', 10, 2.8, 3.5),
      m('Bigmet 500mg', 'Metformin HCl', '500mg', 'Tablet', 'Diabetes', 10, 3.2, 4.0, true),
    ],
  },
  {
    name: 'Healthcare Pharmaceuticals Ltd.',
    contactPerson: 'Healthcare Pharma Desk',
    phone: '+880 2-9632176',
    address: 'Nasir Trade Centre, 89 Bir Uttam CR Datta Rd, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Sergel 20mg', 'Esomeprazole', '20mg', 'Capsule', 'Gastric', 10, 5.6, 7.0),
      m('Sergel 40mg', 'Esomeprazole', '40mg', 'Capsule', 'Gastric', 10, 8.0, 10.0),
      m('Rovast 10mg', 'Rosuvastatin', '10mg', 'Tablet', 'Cardiovascular', 10, 14.4, 18.0, true),
      m('Rovast 20mg', 'Rosuvastatin', '20mg', 'Tablet', 'Cardiovascular', 10, 22.4, 28.0, true),
      m('Coralcal-D', 'Calcium Coral + Vitamin D3', '500mg+200IU', 'Tablet', 'Supplement', 10, 9.6, 12.0),
      m('Milixim 200mg', 'Cefixime Trihydrate', '200mg', 'Capsule', 'Antibiotic', 14, 28.0, 35.0, true),
      m('Linaglip 5mg', 'Linagliptin', '5mg', 'Tablet', 'Diabetes', 10, 16.0, 20.0, true),
      m('Amlocard 5mg', 'Amlodipine', '5mg', 'Tablet', 'Cardiovascular', 10, 4.0, 5.0, true),
      m('Gluco-M 500mg', 'Metformin HCl', '500mg', 'Tablet', 'Diabetes', 10, 3.2, 4.0, true),
    ],
  },
  {
    name: 'Eskayef Pharmaceuticals Ltd. (SK+F)',
    contactPerson: 'SK+F Distribution Desk',
    phone: '+880 2-58817131',
    address: '52 Motijheel C/A, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Losectil 20mg', 'Omeprazole', '20mg', 'Capsule', 'Gastric', 10, 4.8, 6.0),
      m('Tufnil 200mg', 'Tolfenamic Acid', '200mg', 'Tablet', 'Analgesic', 10, 8.0, 10.0),
      m('Lumona 10mg', 'Montelukast Sodium', '10mg', 'Tablet', 'Respiratory', 10, 12.8, 16.0),
      m('Esoral 20mg', 'Esomeprazole', '20mg', 'Tablet', 'Gastric', 10, 5.6, 7.0),
      m('Esoral 40mg', 'Esomeprazole', '40mg', 'Tablet', 'Gastric', 10, 8.0, 10.0),
      m('Cefotil 500mg', 'Cefuroxime Axetil', '500mg', 'Tablet', 'Antibiotic', 8, 36.0, 45.0, true),
      m('Linatab 5mg', 'Linagliptin', '5mg', 'Tablet', 'Diabetes', 10, 16.0, 20.0, true),
      m('Calboral-D', 'Calcium + Vitamin D3', '500mg+200IU', 'Tablet', 'Supplement', 10, 6.4, 8.0),
      m('Cardovas 5mg', 'Amlodipine', '5mg', 'Tablet', 'Cardiovascular', 10, 4.0, 5.0, true),
    ],
  },
  {
    name: 'The ACME Laboratories Ltd.',
    contactPerson: 'ACME Sales Desk',
    phone: '+880 2-48118692',
    address: 'Court de la ACME, 1/4 Kallayanpur, Mirpur Rd, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Monas 10mg', 'Montelukast Sodium', '10mg', 'Tablet', 'Respiratory', 10, 12.8, 16.0),
      m('Monas 4mg', 'Montelukast Sodium', '4mg', 'Tablet', 'Pediatric', 10, 6.4, 8.0),
      m('A-Fenac 50mg', 'Diclofenac Sodium', '50mg', 'Tablet', 'Analgesic', 10, 1.6, 2.0),
      m('A-Clox 500mg', 'Cloxacillin Sodium', '500mg', 'Capsule', 'Antibiotic', 10, 6.0, 7.5, true),
      m('Cefim-3 200mg', 'Cefixime Trihydrate', '200mg', 'Capsule', 'Antibiotic', 14, 28.0, 35.0, true),
      m('Nucap 500mcg', 'Mecobalamin', '500mcg', 'Tablet', 'Vitamin', 10, 6.4, 8.0),
      m('A-Cal D', 'Calcium + Vitamin D3', '500mg+200IU', 'Tablet', 'Supplement', 10, 5.6, 7.0),
      m('Acemet 25mg', 'Indomethacin', '25mg', 'Capsule', 'Analgesic', 10, 1.6, 2.0),
      m('Metfo 500mg', 'Metformin HCl', '500mg', 'Tablet', 'Diabetes', 10, 3.2, 4.0, true),
    ],
  },
  {
    name: 'ACI Limited (Pharmaceuticals)',
    contactPerson: 'ACI Pharma Desk',
    phone: '+880 2-8878603',
    address: 'ACI Centre, 245 Tejgaon I/A, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Atorva 10mg', 'Atorvastatin', '10mg', 'Tablet', 'Cardiovascular', 10, 9.6, 12.0, true),
      m('Atorva 20mg', 'Atorvastatin', '20mg', 'Tablet', 'Cardiovascular', 10, 16.0, 20.0, true),
      m('Indever 10mg', 'Propranolol HCl', '10mg', 'Tablet', 'Cardiovascular', 10, 0.8, 1.0, true),
      m('Amodis 400mg', 'Metronidazole', '400mg', 'Tablet', 'Antibiotic', 10, 1.6, 2.0),
      m('Flexi 100mg', 'Aceclofenac', '100mg', 'Tablet', 'Analgesic', 10, 3.6, 4.5),
      m('Fluclox 500mg', 'Flucloxacillin', '500mg', 'Capsule', 'Antibiotic', 10, 8.8, 11.0, true),
      m('Xeldrin 20mg', 'Omeprazole', '20mg', 'Capsule', 'Gastric', 10, 4.8, 6.0),
      m('Loratin 10mg', 'Loratadine', '10mg', 'Tablet', 'Antihistamine', 10, 2.8, 3.5),
    ],
  },
  {
    name: 'Aristopharma Ltd.',
    contactPerson: 'Aristopharma Sales Desk',
    phone: '+880 2-8351696',
    address: '7 Purana Paltan Line, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Rabe 20mg', 'Rabeprazole Sodium', '20mg', 'Tablet', 'Gastric', 10, 5.6, 7.0),
      m('Neso 500/20mg', 'Naproxen + Esomeprazole', '500/20mg', 'Tablet', 'Analgesic', 10, 9.6, 12.0),
      m('Rupa 10mg', 'Rupatadine Fumarate', '10mg', 'Tablet', 'Antihistamine', 10, 9.6, 12.0),
      m('Neobion', 'Vitamin B1 + B6 + B12', '100/200/0.2mg', 'Tablet', 'Vitamin', 10, 7.2, 9.0),
      m('Afrin Nasal Drops', 'Oxymetazoline HCl', '0.05%', 'Drops', 'ENT', 1, 40.0, 50.0),
      m('Rexcof Syrup 100ml', 'Dextromethorphan + Phenylephrine', '100ml', 'Syrup', 'Respiratory', 1, 68.0, 85.0),
      m('Pansrab 20mg', 'Rabeprazole Sodium', '20mg', 'Tablet', 'Gastric', 10, 5.2, 6.5),
      m('Cefurox 500mg', 'Cefuroxime Axetil', '500mg', 'Tablet', 'Antibiotic', 8, 36.0, 45.0, true),
    ],
  },
  {
    name: 'Opsonin Pharma Ltd.',
    contactPerson: 'Opsonin Depot Desk',
    phone: '+880 2-48311900',
    address: '30 New Eskaton Road, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Finix 20mg', 'Rabeprazole Sodium', '20mg', 'Tablet', 'Gastric', 10, 5.6, 7.0),
      m('Bislol 2.5mg', 'Bisoprolol Fumarate', '2.5mg', 'Tablet', 'Cardiovascular', 10, 4.8, 6.0, true),
      m('Bislol 5mg', 'Bisoprolol Fumarate', '5mg', 'Tablet', 'Cardiovascular', 10, 8.0, 10.0, true),
      m('Pase 0.5mg', 'Clonazepam', '0.5mg', 'Tablet', 'Neurology', 10, 5.2, 6.5, true),
      m('Amilin 25mg', 'Amitriptyline HCl', '25mg', 'Tablet', 'Neurology', 10, 2.0, 2.5, true),
      m('Lorix Cream 30g', 'Permethrin', '5%', 'Ointment', 'Dermatology', 1, 56.0, 70.0),
      m('Ornical-D', 'Calcium + Vitamin D3', '500mg+200IU', 'Tablet', 'Supplement', 10, 5.6, 7.0),
      m('Defon 10mg', 'Domperidone', '10mg', 'Tablet', 'Gastric', 10, 2.4, 3.0),
    ],
  },
  {
    name: 'Navana Pharmaceutical Limited',
    contactPerson: 'Navana Pharma Sales Desk',
    phone: '+880 2-8878722',
    address: 'House 99, Road 4, Block B, Banani, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Fixcef 200mg', 'Cefixime Trihydrate', '200mg', 'Capsule', 'Antibiotic', 14, 28.0, 35.0, true),
      m('Arokast 10mg', 'Montelukast Sodium', '10mg', 'Tablet', 'Respiratory', 30, 12.8, 16.0),
      m('Allertin 10mg', 'Cetirizine Dihydrochloride', '10mg', 'Tablet', 'Antihistamine', 100, 2.4, 3.0),
      m('NV-Met 500mg', 'Metformin HCl', '500mg', 'Tablet', 'Diabetes', 50, 3.2, 4.0, true),
      m('Olmepin 20mg', 'Olmesartan Medoxomil', '20mg', 'Tablet', 'Cardiovascular', 30, 8.0, 10.0, true),
      m('L-Amlo 5mg', 'Amlodipine Besylate', '5mg', 'Tablet', 'Cardiovascular', 50, 4.0, 5.0, true),
      m('Pregan 75mg', 'Pregabalin', '75mg', 'Capsule', 'Neurology', 30, 12.0, 15.0, true),
      m('Itracon 100mg', 'Itraconazole', '100mg', 'Capsule', 'Antifungal', 14, 16.0, 20.0, true),
      m('Sefox 200mg', 'Cefpodoxime Proxetil', '200mg', 'Tablet', 'Antibiotic', 14, 32.0, 40.0, true),
      m('Alba 400mg', 'Albendazole', '400mg', 'Tablet', 'Anthelmintic', 40, 4.0, 5.0),
    ],
  },
  {
    name: 'Radiant Pharmaceuticals Ltd.',
    contactPerson: 'Radiant Distribution Desk',
    phone: '+880 2-9668282',
    address: '22/1 Dhanmondi, Road 2, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Exium Mups 20mg', 'Esomeprazole Magnesium', '20mg', 'Tablet', 'Gastric', 14, 7.2, 9.0),
      m('Exium Mups 40mg', 'Esomeprazole Magnesium', '40mg', 'Tablet', 'Gastric', 14, 11.2, 14.0),
      m('Coralcal DX', 'Calcium Coral + Vitamin D3', '600mg+400IU', 'Tablet', 'Supplement', 10, 12.0, 15.0),
      m('Naprosyn 500mg', 'Naproxen', '500mg', 'Tablet', 'Analgesic', 10, 8.8, 11.0),
      m('Rivotril 0.5mg', 'Clonazepam', '0.5mg', 'Tablet', 'Neurology', 10, 7.2, 9.0, true),
      m('Rosuvas 10mg', 'Rosuvastatin', '10mg', 'Tablet', 'Cardiovascular', 10, 14.4, 18.0, true),
      m('Pantocal 20mg', 'Pantoprazole', '20mg', 'Tablet', 'Gastric', 10, 5.6, 7.0),
    ],
  },
  {
    name: 'Popular Pharmaceuticals Ltd.',
    contactPerson: 'Popular Pharma Desk',
    phone: '+880 2-9669480',
    address: 'Sheltech Panthakunja, 17 Shukrabad, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Pari 20mg', 'Rabeprazole Sodium', '20mg', 'Tablet', 'Gastric', 10, 5.6, 7.0),
      m('Montex 10mg', 'Montelukast Sodium', '10mg', 'Tablet', 'Respiratory', 10, 12.0, 15.0),
      m('Deslor 5mg', 'Desloratadine', '5mg', 'Tablet', 'Antihistamine', 10, 3.2, 4.0),
      m('Bilstah 20mg', 'Bilastine', '20mg', 'Tablet', 'Antihistamine', 10, 12.0, 15.0),
      m('Glycenor M 5/500mg', 'Empagliflozin + Metformin', '5/500mg', 'Tablet', 'Diabetes', 10, 16.0, 20.0, true),
      m('Cefpop 200mg', 'Cefixime Trihydrate', '200mg', 'Capsule', 'Antibiotic', 14, 26.4, 33.0, true),
      m('Calpop-D', 'Calcium + Vitamin D3', '500mg+200IU', 'Tablet', 'Supplement', 10, 5.6, 7.0),
    ],
  },
  {
    name: 'Drug International Ltd.',
    contactPerson: 'Drug International Sales',
    phone: '+880 2-9885691',
    address: 'Khwaja Enayetpuri Tower, 17 Green Road, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Pansec 20mg', 'Pantoprazole Sodium', '20mg', 'Tablet', 'Gastric', 10, 5.2, 6.5),
      m('Pansec 40mg', 'Pantoprazole Sodium', '40mg', 'Tablet', 'Gastric', 10, 7.6, 9.5),
      m('Ketorol 10mg', 'Ketorolac Tromethamine', '10mg', 'Tablet', 'Analgesic', 10, 8.8, 11.0, true),
      m('Clopilet 75mg', 'Clopidogrel', '75mg', 'Tablet', 'Cardiovascular', 10, 9.6, 12.0, true),
      m('Molid 10mg', 'Torasemide', '10mg', 'Tablet', 'Cardiovascular', 10, 6.4, 8.0, true),
      m('D-Cef 200mg', 'Cefixime Trihydrate', '200mg', 'Capsule', 'Antibiotic', 14, 26.4, 33.0, true),
      m('B-50 Forte', 'Vitamin B-Complex', 'Standard', 'Capsule', 'Vitamin', 10, 2.4, 3.0),
    ],
  },
  {
    name: 'The Ibn Sina Pharmaceutical Industry PLC',
    contactPerson: 'Ibn Sina Pharma Desk',
    phone: '+880 2-9119564',
    address: 'Tanin Center, 3 Asad Gate, Mirpur Road, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Gastril Antacid', 'Aluminium + Magnesium Hydroxide', '250/400mg', 'Tablet', 'Gastric', 10, 1.6, 2.0),
      m('Cee-Vite 250mg', 'Vitamin C (Ascorbic Acid)', '250mg', 'Tablet', 'Vitamin', 10, 1.6, 2.0),
      m('Sina-Cef 200mg', 'Cefixime Trihydrate', '200mg', 'Capsule', 'Antibiotic', 14, 26.4, 33.0, true),
      m('Sinaprazol 20mg', 'Omeprazole', '20mg', 'Capsule', 'Gastric', 10, 4.4, 5.5),
      m('Sinamont 10mg', 'Montelukast Sodium', '10mg', 'Tablet', 'Respiratory', 10, 12.0, 15.0),
      m('Sinafen 120mg', 'Fexofenadine HCl', '120mg', 'Tablet', 'Antihistamine', 10, 6.8, 8.5),
      m('Thymolin Syrup 100ml', 'Herbal Cough Expectorant', '100ml', 'Syrup', 'Respiratory', 1, 72.0, 90.0),
    ],
  },
  {
    name: 'General Pharmaceuticals Ltd.',
    contactPerson: 'General Pharma Sales',
    phone: '+880 2-9550842',
    address: 'Sara Aftab Tower, 29 Ring Road, Shyamoli, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('G-Cef 200mg', 'Cefixime Trihydrate', '200mg', 'Capsule', 'Antibiotic', 14, 26.4, 33.0, true),
      m('Genofix 500mg', 'Cefuroxime Axetil', '500mg', 'Tablet', 'Antibiotic', 8, 34.4, 43.0, true),
      m('Montek 10mg', 'Montelukast Sodium', '10mg', 'Tablet', 'Respiratory', 10, 12.0, 15.0),
      m('Esogard 20mg', 'Esomeprazole', '20mg', 'Capsule', 'Gastric', 10, 5.2, 6.5),
      m('G-Met 500mg', 'Metformin HCl', '500mg', 'Tablet', 'Diabetes', 10, 3.0, 3.8, true),
      m('G-Algin 50mg', 'Tiemonium Methylsulfate', '50mg', 'Tablet', 'Gastrointestinal', 10, 6.0, 7.5),
      m('Calgen-D', 'Calcium + Vitamin D3', '500mg+200IU', 'Tablet', 'Supplement', 10, 5.6, 7.0),
    ],
  },
  {
    name: 'Orion Pharma Ltd.',
    contactPerson: 'Orion Pharma Sales',
    phone: '+880 2-9567911',
    address: 'Orion House, 153-154 Tejgaon I/A, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Remac 100mg', 'Aceclofenac', '100mg', 'Tablet', 'Analgesic', 10, 3.6, 4.5),
      m('Oricon 20mg', 'Esomeprazole', '20mg', 'Capsule', 'Gastric', 10, 5.2, 6.5),
      m('Oricef 200mg', 'Cefixime Trihydrate', '200mg', 'Capsule', 'Antibiotic', 14, 26.4, 33.0, true),
      m('Orilox 500mg', 'Levofloxacin', '500mg', 'Tablet', 'Antibiotic', 10, 12.0, 15.0, true),
      m('Orikast 10mg', 'Montelukast Sodium', '10mg', 'Tablet', 'Respiratory', 10, 12.0, 15.0),
      m('Orical-D', 'Calcium + Vitamin D3', '500mg+200IU', 'Tablet', 'Supplement', 10, 5.6, 7.0),
    ],
  },
  {
    name: 'UniMed UniHealth Pharmaceuticals Ltd.',
    contactPerson: 'UniMed UniHealth Sales',
    phone: '+880 2-8870751',
    address: 'House 20, Road 99, Gulshan-2, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Valzaar 80mg', 'Valsartan', '80mg', 'Tablet', 'Cardiovascular', 10, 9.6, 12.0, true),
      m('Rabicip 20mg', 'Rabeprazole Sodium', '20mg', 'Tablet', 'Gastric', 10, 5.6, 7.0),
      m('Vomistop 10mg', 'Domperidone', '10mg', 'Tablet', 'Gastric', 10, 2.8, 3.5),
      m('Mucosol Syrup 100ml', 'Ambroxol HCl', '15mg/5ml', 'Syrup', 'Respiratory', 1, 44.0, 55.0),
      m('Provital Multivitamin', 'Multivitamin + Multiminerals', 'A-Z', 'Tablet', 'Vitamin', 30, 8.0, 10.0),
      m('U-Met 500mg', 'Metformin HCl', '500mg', 'Tablet', 'Diabetes', 10, 3.2, 4.0, true),
    ],
  },
  {
    name: 'Beacon Pharmaceuticals PLC',
    contactPerson: 'Beacon Pharma Desk',
    phone: '+880 2-58617341',
    address: 'Beacon Business Centre, 9/B/2 Toyenbee Circular Rd, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Nocard 5mg', 'Amlodipine', '5mg', 'Tablet', 'Cardiovascular', 10, 4.0, 5.0, true),
      m('Sofovir 400mg', 'Sofosbuvir', '400mg', 'Tablet', 'Antiviral', 28, 320.0, 400.0, true),
      m('Beacef 200mg', 'Cefixime Trihydrate', '200mg', 'Capsule', 'Antibiotic', 14, 26.4, 33.0, true),
      m('Beaprazol 20mg', 'Esomeprazole', '20mg', 'Capsule', 'Gastric', 10, 5.2, 6.5),
      m('Beakast 10mg', 'Montelukast Sodium', '10mg', 'Tablet', 'Respiratory', 10, 12.0, 15.0),
      m('Beacal-D', 'Calcium + Vitamin D3', '500mg+200IU', 'Tablet', 'Supplement', 10, 5.6, 7.0),
    ],
  },
  {
    name: 'Ziska Pharmaceuticals Ltd.',
    contactPerson: 'Ziska Sales Desk',
    phone: '+880 2-8144830',
    address: 'House 17, Road 27, Dhanmondi, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Cefpodox 200mg', 'Cefpodoxime Proxetil', '200mg', 'Tablet', 'Antibiotic', 14, 30.4, 38.0, true),
      m('Zynocet 5mg', 'Levocetirizine', '5mg', 'Tablet', 'Antihistamine', 10, 2.8, 3.5),
      m('Zispra 20mg', 'Esomeprazole', '20mg', 'Capsule', 'Gastric', 10, 5.2, 6.5),
      m('Ziskast 10mg', 'Montelukast Sodium', '10mg', 'Tablet', 'Respiratory', 10, 12.0, 15.0),
      m('Zismet 500mg', 'Metformin HCl', '500mg', 'Tablet', 'Diabetes', 10, 3.0, 3.8, true),
      m('Ziscal-D', 'Calcium + Vitamin D3', '500mg+200IU', 'Tablet', 'Supplement', 10, 5.6, 7.0),
    ],
  },
  {
    name: 'Nuvista Pharma Ltd.',
    contactPerson: 'Nuvista Sales Desk',
    phone: '+880 2-9894481',
    address: 'Mascot Plaza, Sector 7, Uttara, Dhaka',
    paymentTermsDays: 30,
    medicines: [
      m('Microgest 100mg', 'Progesterone Micronized', '100mg', 'Capsule', 'Hormone', 10, 14.4, 18.0, true),
      m('Marvelon 21s', 'Desogestrel + Ethinylestradiol', '150/30mcg', 'Tablet', 'Hormone', 21, 160.0, 200.0),
      m('Remeron 15mg', 'Mirtazapine', '15mg', 'Tablet', 'Neurology', 10, 12.0, 15.0, true),
      m('Nuvacal-D', 'Calcium + Vitamin D3', '500mg+200IU', 'Tablet', 'Supplement', 10, 6.4, 8.0),
      m('Nuvaprazol 20mg', 'Esomeprazole', '20mg', 'Capsule', 'Gastric', 10, 5.6, 7.0),
    ],
  },
  {
    name: 'SMC Enterprise Ltd.',
    contactPerson: 'SMC Distribution Desk',
    phone: '+880 2-9821074',
    address: 'SMC Tower, 33 Banani C/A, Dhaka',
    paymentTermsDays: 15,
    medicines: [
      m('Orsaline-N', 'Oral Rehydration Salts (WHO)', '10.25g', 'Sachet', 'Rehydration', 20, 4.8, 6.0),
      m('Tasty Saline', 'Flavored Oral Rehydration Salts', '10.5g', 'Sachet', 'Rehydration', 20, 5.6, 7.0),
      m('MoniMix Micronutrient', 'Iron + Folic Acid + Zinc + Vit A/C', '1g', 'Sachet', 'Pediatric', 30, 3.2, 4.0),
      m('Zinc 20mg Dispersible', 'Zinc Sulfate Monohydrate', '20mg', 'Tablet', 'Pediatric', 10, 2.0, 2.5),
      m('SMC Oral Rehydration Pack', 'ORS Family Pack (10 Sachets)', '10x10.25g', 'Sachet', 'Rehydration', 1, 48.0, 60.0),
    ],
  },
];

function coreCompanyKey(raw: string): string {
  return raw
    .replace(
      /\b(the|pharmaceuticals?|pharma|ltd\.?|limited|plc|laboratories|labs|enterprise|industry|inc\.?|\(sk\+f\)|\(pharmaceuticals\))\b/gi,
      ''
    )
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

export async function syncBdPharmaCatalogForTenant(tenantId: Types.ObjectId): Promise<{
  companiesCreated: number;
  medicinesAdded: number;
  totalCompanies: number;
  totalMedicines: number;
}> {
  const existingSupplierDocs = await Supplier.find({ tenantId }).select('_id name').lean();
  const existingSuppliers: Array<{ _id: Types.ObjectId; name: string }> = existingSupplierDocs.map(
    (s) => ({ _id: s._id as Types.ObjectId, name: s.name })
  );
  const existingMeds = await Medicine.find({ tenantId }).select('name barcode supplierId').lean();

  const existingNames = new Set(existingMeds.map((med) => med.name.trim().toLowerCase()));
  const existingBarcodes = new Set(existingMeds.map((med) => med.barcode.trim().toLowerCase()));

  let companiesCreated = 0;
  let medicinesAdded = 0;
  const docsToInsert: Record<string, unknown>[] = [];

  for (let cIdx = 0; cIdx < BD_PHARMA_CATALOG.length; cIdx += 1) {
    const comp = BD_PHARMA_CATALOG[cIdx];
    const targetCore = coreCompanyKey(comp.name);

    let supplier = existingSuppliers.find((s) => {
      const sCore = coreCompanyKey(s.name);
      return Boolean(sCore && targetCore && (sCore.startsWith(targetCore) || targetCore.startsWith(sCore)));
    });

    if (!supplier) {
      const createdSup = await Supplier.create({
        tenantId,
        name: comp.name,
        contactPerson: comp.contactPerson,
        phone: comp.phone,
        address: comp.address,
        paymentTermsDays: comp.paymentTermsDays,
        outstandingBalance: 0,
        totalPurchased: 0,
        isActive: true,
      });
      supplier = { _id: createdSup._id as Types.ObjectId, name: createdSup.name };
      existingSuppliers.push(supplier);
      companiesCreated += 1;
    }

    for (let mIdx = 0; mIdx < comp.medicines.length; mIdx += 1) {
      const med = comp.medicines[mIdx];
      const normName = med.name.trim().toLowerCase();
      if (existingNames.has(normName)) continue;

      let barcode = `8942${String(cIdx + 1).padStart(2, '0')}${String(mIdx + 1).padStart(3, '0')}001`;
      while (existingBarcodes.has(barcode.toLowerCase())) {
        barcode = `894${Math.floor(100000000 + Math.random() * 899999999)}`;
      }

      existingNames.add(normName);
      existingBarcodes.add(barcode.toLowerCase());

      docsToInsert.push({
        tenantId,
        supplierId: supplier._id,
        name: med.name,
        genericName: med.genericName,
        brand: med.name,
        manufacturer: supplier.name,
        category: med.category,
        dosageForm: med.dosageForm,
        strength: med.strength,
        unit: med.dosageForm === 'Syrup' || med.dosageForm === 'Drops' ? 'Bottle' : 'Piece',
        packSize: med.packSize,
        barcode,
        purchasePrice: med.purchasePrice,
        sellingPrice: med.sellingPrice,
        reorderLevel: Math.max(10, med.packSize * 2),
        rackLocation: med.rackLocation || `${String.fromCharCode(65 + (cIdx % 12))}-${String(mIdx + 1).padStart(2, '0')}`,
        prescriptionRequired: Boolean(med.prescriptionRequired),
        isActive: true,
      });
    }
  }

  if (docsToInsert.length > 0) {
    await Medicine.insertMany(docsToInsert, { ordered: false }).catch(() => {});
    medicinesAdded = docsToInsert.length;
  }

  const [totalCompanies, totalMedicines] = await Promise.all([
    Supplier.countDocuments({ tenantId }),
    Medicine.countDocuments({ tenantId, isActive: true }),
  ]);

  return { companiesCreated, medicinesAdded, totalCompanies, totalMedicines };
}
