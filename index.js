require('dotenv').config();

const BASE_URL = 'https://assessment.ksensetech.com/api';
const MAX_RETRIES = 6;       // Retry per page for 500/503/429
const PAGE_DELAY_MS = 300;   // 0.3s delay between page fetches

// --- Helper ---
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// --- Blood Pressure ---
function parseBloodPressure(bp) {
  if (!bp || typeof bp !== 'string') return null;
  const parts = bp.split('/');
  if (parts.length !== 2) return null;
  const systolic = Number(parts[0]);
  const diastolic = Number(parts[1]);
  if (Number.isNaN(systolic) || Number.isNaN(diastolic)) return null;
  return { systolic, diastolic };
}

function bloodPressureScore(bp) {
  const parsed = parseBloodPressure(bp);
  if (!parsed) return 0;

  const { systolic, diastolic } = parsed;

  const systolicScore =
    systolic >= 140 ? 4 :
    systolic >= 130 ? 3 :
    systolic >= 120 ? 2 : 1;

  const diastolicScore =
    diastolic >= 90 ? 4 :
    diastolic >= 80 ? 3 :
    diastolic < 80 ? (systolic < 120 && diastolic < 80 ? 1 : 2) : 0;

  return Math.max(systolicScore, diastolicScore);
}

// --- Temperature ---
function temperatureScore(temp) {
  const t = Number(temp);
  if (Number.isNaN(t)) return 0;
  if (t >= 101.0) return 2;
  if (t >= 99.6) return 1;
  return 0;
}

// --- Age ---
function ageScore(age) {
  const a = Number(age);
  if (Number.isNaN(a)) return 0;
  return a > 65 ? 2 : 1;
}

// --- Data Quality ---
function hasDataQualityIssue(p) {
  const bpValid = parseBloodPressure(p.blood_pressure);
  const tempValid = !Number.isNaN(Number(p.temperature));
  const ageValid = !Number.isNaN(Number(p.age));
  return !(bpValid && tempValid && ageValid);
}

// --- Fetch single page ---
async function fetchPage(page) {
  let attempt = 1;
  while (attempt <= MAX_RETRIES) {
    try {
      const response = await fetch(`${BASE_URL}/patients?page=${page}&limit=5`, {
        headers: { 'x-api-key': process.env.API_KEY }
      });

      if (response.status === 429) {
        await sleep(PAGE_DELAY_MS * attempt); // backoff
        attempt++;
        continue;
      }

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const data = await response.json();
      if (Array.isArray(data.data)) return data;
      throw new Error('Invalid data format');

    } catch (err) {
      await sleep(PAGE_DELAY_MS * attempt);
      attempt++;
    }
  }
  return null;
}

// --- Fetch all patients ---
async function fetchAllPatients() {
  let page = 1;
  let allPatients = [];
  let hasNext = true;

  while (hasNext) {
    const data = await fetchPage(page);
    if (data && Array.isArray(data.data)) {
      allPatients.push(...data.data);
      hasNext = data.pagination?.hasNext ?? false;
    } else {
      hasNext = true; // continue even if a page failed
    }
    page++;
    await sleep(PAGE_DELAY_MS);
  }

  return allPatients;
}

// --- Submit results ---
async function submitResults(results) {
  try {
    const response = await fetch(`${BASE_URL}/submit-assessment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.API_KEY },
      body: JSON.stringify(results)
    });

    const data = await response.json();
    console.log('✅ Submission Response:', data);
  } catch (err) {
    console.error('❌ Submission failed:', err);
  }
}

// --- Main ---
(async () => {
  const patients = await fetchAllPatients();
  console.log(`✅ Total patients fetched: ${patients.length}`);

  const highRisk = new Set();
  const fever = new Set();
  const dataQuality = new Set();

  for (const p of patients) {
    const totalScore = bloodPressureScore(p.blood_pressure) +
                       temperatureScore(p.temperature) +
                       ageScore(p.age);

    if (totalScore >= 4) highRisk.add(p.patient_id);
    if (!Number.isNaN(Number(p.temperature)) && Number(p.temperature) >= 99.6) fever.add(p.patient_id);
    if (hasDataQualityIssue(p)) dataQuality.add(p.patient_id);
  }

  const results = {
    high_risk_patients: [...highRisk],
    fever_patients: [...fever],
    data_quality_issues: [...dataQuality]
  };

  console.log('✅ Alert Lists:', results);

  await submitResults(results);
})();
