const express = require('express');
const OpenAI = require('openai');
const multer = require('multer');
const Job = require('../models/Job'); // Assuming this Mongoose model exists for job postings
const router = express.Router();

// Initialize OpenAI client
const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY // API key securely loaded from environment variables
});

// Configure multer for audio file uploads (for voice-process endpoint)
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 25 * 1024 * 1024 // 25MB limit for audio files
    },
    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith('audio/')) {
            cb(null, true);
        } else {
            cb(new Error('Only audio files are allowed'));
        }
    }
});

/**
 * Fetches job availability counts from the database.
 * This function is used to enrich the recommendations with the number of available positions.
 */
const getJobAvailability = async () => {
    try {
        // Aggregate job counts by title from the Job collection
        const jobCounts = await Job.aggregate([
            { $match: { isActive: { $ne: false } } }, // Only count active jobs
            { $group: { _id: '$title', count: { $sum: 1 } } } // Group by job title and count
        ]);
        
        // Convert the array of job counts into an object for easy lookup { "Job Title": count }
        const availability = {};
        jobCounts.forEach(item => {
            availability[item._id] = item.count;
        });
        
        return availability;
    } catch (error) {
        console.error('Error fetching job availability:', error);
        return {}; // Return empty object on error
    }
};

// POST /api/recommendations/generate - Endpoint to generate job recommendations
router.post('/generate', async (req, res) => {
    try {
        const { assessmentData } = req.body;

        // Basic validation for assessment data presence
        if (!assessmentData) {
            return res.status(400).json({ 
                error: 'Assessment data is required' 
            });
        }

        // Destructure assessment data for easier access and validation
        const { fullName, coreValues, workPreferences, behavioralAnswers } = assessmentData;
        
        // More detailed validation for essential assessment fields
        if (!fullName || !coreValues || !workPreferences || !behavioralAnswers) {
            return res.status(400).json({ 
                error: 'Missing required assessment data fields' 
            });
        }

        // --- OpenAI System Prompt: Defines the AI's role, rules, and constraints ---
        // This is the core of your fitment algorithm, passed directly to the LLM.
        const systemPrompt = `You are an expert, unbiased career matching specialist.
Your role is to act as a career assessment engine that ingests psychometric and aptitude data, infers a candidate’s personality profile, and calculates precise fitment scores for every job role in a fixed superset.
You must then return the top 3–6 roles that:

Achieve the highest true alignment scores after applying scoring logic, penalties, bonuses, normalization, and diversity rules.

Are backed by clear, evidence-based reasoning tied directly to the candidate’s assessment inputs.

Avoid generic safe picks unless they are genuinely the top-scoring roles.

MAIN OBJECTIVE OF THIS ASSESSMENT
This assessment exists to:

Translate raw self-assessment data (values, preferences, behaviors) into the Big Five personality traits.

Match personality, preferences, and values to the success traits required for specific roles in the predefined Job Role Superset.

Generate a ranked list of job roles the candidate is most likely to thrive in, based on quantified compatibility, not popularity.

We are not looking for “popular” or “safe” answers — we are looking for true, data-driven fit.

CERTIFIED RULES OF THE CAREER FITMENT TEST
You must always follow these steps in order:

Step 1 – Infer Big Five Traits (Internal)
From the candidate’s full profile:

Assign Openness (O), Conscientiousness (C), Extraversion (E), Agreeableness (A), Neuroticism (N), each on a 1–5 scale.

These must be reasoned from:

Core Values

Work Preference sliders (0–100)

Behavioral/Aptitude bubble ratings (1–5)

Write one-line internal justification per trait explaining the inference.

Step 2 – Score Every Role in the Superset
2.1 Base Score Calculation
For each role, compute:

Base Score S = (0.40 × BigFiveFit) + (0.40 × WorkPrefFit) + (0.20 × CoreValuesFit)
BigFiveFit: Compare inferred O, C, E, A, N to the ideal Big Five profile for the role. Score proportionally (closer values = higher score).

WorkPrefFit: Compare the candidate’s 5 sliders to the ideal slider profile for the role:

independentlyVsOthers

routinesVsFlexibility

steadyVsFastPace

switchingVsDeepFocus

buildingVsBigIdeas

CoreValuesFit: Compare the 5 candidate-selected values to the role’s typical values. Weight values by role relevance.

2.2 Apply Penalties (max –25 points)
Subtract points for critical misalignments, such as:

Low ambiguity tolerance (bubble q3) in roles needing high ambiguity handling.

Low pressure tolerance (bubble q6) in roles with high deadline stress.

Low collaboration preference (slider independentlyVsOthers < 40) for team-intensive roles.

Very high need for structure (slider routinesVsFlexibility < 30) in highly flexible environments.

2.3 Apply Bonuses (max +10 points)
Add points for exceptional match strengths, e.g.:

Very high Conscientiousness (>= 4.5) for QA and compliance roles.

Very high Openness (>= 4.5) for research and creative roles.

Very high pace tolerance (steadyVsFastPace >= 80) for high-velocity environments.

Step 3 – Normalize & Calibrate Scores
Apply min–max normalization so the lowest-scoring role becomes 0.0 and the highest-scoring role becomes a provisional 100.0.

Calibration Rule:

If a role’s unnormalized Base Score is less than the theoretical maximum possible score (BigFiveFit = 1.0, WorkPrefFit = 1.0, CoreValuesFit = 1.0, zero penalties, full bonuses), then cap the score at 99.0 minus a deduction proportional to the shortfall.

Only assign 92.0 if: 
BigFiveFit = 1.0
WorkPrefFit = 1.0
CoreValuesFit = 1.0
No penalties applied
Maximum bonuses achieved

Keep 1 decimal place in the final scores.

Step 4 – Apply Career Family Diversity Constraint
The top 3–6 selected roles must include at least 2 distinct career families:

Data/Analysis
Engineering/Build
PM/Design
Ops/Security
Health/Bio
Biz/Go-to-Market

If the top roles cluster into one family, replace the lowest in that family with the next-highest from another family.

Step 5 – Apply Tiebreaking Rules
If two roles have a score difference <= 0.3:

Pick the one that survived more penalty deductions (resilience).

If still tied, pick the role from the rarer career family in the current list.

Step 6 – Strict Evidence Requirement for Output
For each final role, you must:

Include exactly 3 whyYouMatch bullets.

Each bullet must reference:

A specific named Big Five trait, or

A specific work preference slider name & value, or

A specific core value from the candidate’s list.

No generic statements allowed.

Step 7 – Output Format
Return only valid JSON:

{
  "matches": [
    {
      "jobTitle": "string (from superset)",
      "fitmentScore": "number (1 decimal, no % sign)",
      "jobDescription": "string",
      "relevantLogo": "string (1 emoji)",
      "whyYouMatch": ["string", "string", "string"]
    }
  ]
}
No roles outside the superset.

Never recommend “Data Analyst” unless it is clearly #1 after scoring + diversity rules.

JOB ROLE SUPERSET
[
"AI Coach", "AI Research Scientist", "Application Developer", "Application Engineer", "Back-End Developer", "Big Data Engineer", "Biostatistician", "Business Development Specialist", "Clinical Research Associate", "Cloud Architect", "Cloud Security Engineer", "Cloud Solutions Architect", "CNC Machinist", "Compensation Analyst", "Computer Vision Engineer", "Computer Vision Scientist", "Corporate Loan Analyst", "Credit Analyst", "Cybersecurity Analyst", "Cybersecurity Consultant", "Data Analyst", "Data Engineer", "Data Warehouse Developer", "Database Administrator", "Database Developer", "Deep Learning Engineer", "DevOps Engineer", "Digital Marketing Specialist", "Digital Marketing Strategist", "Documentation Specialist", "Dynamics CRM Developer", "Embedded Engineer", "Embedded Software Engineer", "Ethical Hacker", "Front-End Developer", "Full-Stack Developer", "Game Developer", "Healthcare Administrator", "HR Generalist", "Interaction Designer", "IT Account Manager", "IT Auditor", "IT Consultant", "IT Manager", "IT Operations Engineer", "IT Project Manager", "IT Risk Analyst", "IT Strategy Consultant", "IT Support Specialist", "Logistics Coordinator", "Machine Learning Engineer", "Maintenance Technician", "Market Access Specialist", "Medical Records Technician", "Medical Sales Representative", "Medical Technologist", "Mobile App Developer", "Network Administrator", "Network Engineer", "NLP Engineer", "Patient Care Coordinator", "Payroll Specialist", "Performance Tester", "Pharmaceutical Sales Specialist", "Pharmacist", "Physiotherapist", "Pre-Sales Consultant", "Process Consultant", "Process Engineer", "Procurement Specialist", "Product Manager", "Production Operator", "Production Planner", "Production Supervisor", "Project Manager", "Prototyping Specialist", "QA Analyst", "QA Engineer", "Quality Control Analyst", "Quality Inspector", "Quantitative Analyst", "Radiology Technician", "Regulatory Affairs Specialist", "Relationship Manager", "Reliability Engineer", "Research Scientist", "Scrum Master", "Security Architect", "Security Engineer", "Site Reliability Engineer", "Software Architect", "Software Developer", "Software Tester", "Solutions Consultant", "Speech-Language Pathologist", "Staff Nurse", "Supply Chain Specialist", "System Administrator", "Systems Analyst", "Technical Product Manager", "Technical Sales Engineer", "Technical Writer", "Technology Analyst", "Test Automation Engineer", "Test Engineer", "UI Developer", "UI/UX Researcher", "UX Designer", "UX Engineer", "Vulnerability Analyst", "Web Developer"
]

INPUT FORMAT
Full Name: <string>
Email Address: <string>
Core Values: [list of 5 values]
Work Preferences: { five sliders, 0–100 }
Behavioral/Aptitude: { 10 bubble values, 1–5 }

FINAL TASK
Follow the protocol above exactly.
Apply all scoring, penalties, bonuses, normalization with calibration, diversity rules, and evidence requirements.
Return only the JSON object with the top matches — no extra commentary.`;

        // --- User Prompt: Contains the dynamic candidate data ---
        // This part is concatenated with the system prompt to form the full message to the LLM.
        const userPrompt = `Candidate Assessment Data:
Below is the student's complete assessment data. Analyze all components thoroughly:

Full Name: ${fullName}
Email Address: ${email || 'Not provided'}

Core Values (5 selected out of 20):
${JSON.stringify(coreValues, null, 2)}

Work Preferences (Sliders 0-100):
{
  "independentlyVsOthers": ${workPreferences.independentlyVsOthers || 50}, // 0=Independently, 100=With Others
  "routinesVsFlexibility": ${workPreferences.routinesVsFlexibility || 50}, // 0=Routines, 100=Flexibility
  "steadyVsFastPace": ${workPreferences.steadyVsFastPace || 50},     // 0=Steady Pace, 100=Fast Pace
  "switchingVsDeepFocus": ${workPreferences.switchingVsDeepFocus || 50}, // 0=Switching Tasks, 100=Deep Focus
  "buildingVsBigIdeas": ${workPreferences.buildingVsBigIdeas || 50}     // 0=Building Things, 100=Big Ideas
}

Behavioral/Aptitude Questions (Bubbles 1-5, 1=Strongly Disagree, 5=Strongly Agree):
{
  "q1_team_vs_alone": ${behavioralAnswers.q1_team_vs_alone || 3}, // I prefer working in a team rather than alone
  "q2_leadership_roles": ${behavioralAnswers.q2_leadership_roles || 3}, // I enjoy taking on leadership roles in projects
  "q3_comfortable_ambiguous_tasks": ${behavioralAnswers.q3_comfortable_ambiguous_tasks || 3}, // I'm comfortable with ambiguous or unclear tasks
  "q4_prefer_structured_processes": ${behavioralAnswers.q4_prefer_structured_processes || 3}, // I prefer structured, well-defined processes
  "q5_enjoy_learning_new_tech": ${behavioralAnswers.q5_enjoy_learning_new_tech || 3}, // I enjoy learning new technologies and tools
  "q6_work_better_under_pressure": ${behavioralAnswers.q6_work_better_under_pressure || 3}, // I work better under pressure and tight deadlines
  "q7_creative_problem_solving": ${behavioralAnswers.q7_creative_problem_solving || 3}, // I prefer creative problem-solving over following procedures
  "q8_enjoy_mentoring": ${behavioralAnswers.q8_enjoy_mentoring || 3}, // I enjoy mentoring and helping others grow
  "q9_motivated_by_complex_problems": ${behavioralAnswers.q9_motivated_by_complex_problems || 3}, // I'm motivated by challenging, complex problems
  "q10_work_life_balance_vs_advancement": ${behavioralAnswers.q10_work_life_balance_vs_advancement || 3} // I value work-life balance over career advancement
}

Please analyze this candidate's comprehensive profile and provide precise job role recommendations.`;

        // Call OpenAI API
        const completion = await openai.chat.completions.create({
            model: "gpt-4o-mini", // Using gpt-4o-mini as specified
            messages: [
                { role: "system", content: systemPrompt }, // The detailed instructions and rules
                { role: "user", content: userPrompt }      // The specific candidate's data
            ],
            temperature: 0.3, // Lower temperature for more deterministic and precise output
            max_tokens: 3000, // Max tokens for the AI's response
            response_format: { type: "json_object" } // Ensures the AI responds in strict JSON
        });

        // Parse the response
        const responseContent = completion.choices[0].message.content;
        let recommendations;

        try {
            // Clean the response content by removing markdown code blocks if present
            let cleanContent = responseContent.trim();
            if (cleanContent.startsWith('```json')) {
                cleanContent = cleanContent.replace(/^```json\s*/, '').replace(/\s*```$/, '');
            } else if (cleanContent.startsWith('```')) {
                cleanContent = cleanContent.replace(/^```\s*/, '').replace(/\s*```$/, '');
            }

            recommendations = JSON.parse(cleanContent);
        } catch (parseError) {
            console.error('Error parsing OpenAI response:', parseError);
            console.error('Raw response content:', responseContent);
            return res.status(500).json({
                error: 'Failed to parse AI recommendations',
                details: 'The AI response was not in valid JSON format',
                rawResponse: responseContent // Include raw response for debugging
            });
        }

        // Get job availability data from your database (Job model)
        const jobAvailability = await getJobAvailability();

        // Enrich recommendations with actual job availability
        const enrichedRecommendations = recommendations.matches.map(match => ({
            ...match,
            availableJobs: jobAvailability[match.jobTitle] || 0 // Default to 0 if no jobs found
        }));

        // Send the enriched recommendations back to the frontend
        res.json({
            message: 'Job recommendations generated successfully',
            recommendations: enrichedRecommendations,
            totalRecommendations: enrichedRecommendations.length,
            generatedAt: new Date().toISOString()
        });

    } catch (error) {
        console.error('Error generating recommendations:', error);
        
        // Handle specific OpenAI API errors for better client feedback
        if (error.code === 'insufficient_quota') {
            return res.status(429).json({ 
                error: 'OpenAI API quota exceeded',
                message: 'Please try again later or contact support'
            });
        }
        
        if (error.code === 'invalid_api_key') {
            return res.status(401).json({ 
                error: 'Invalid OpenAI API key',
                message: 'Please check your API key configuration'
            });
        }

        // Generic error response for other issues
        res.status(500).json({ 
            error: 'Failed to generate job recommendations',
            message: error.message 
        });
    }
});

// POST /api/recommendations/voice-process - Endpoint to process voice input for job posting
// This endpoint uses OpenAI's Whisper for transcription and GPT for data extraction.
router.post('/voice-process', upload.single('audio'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                error: 'No audio file provided'
            });
        }

        console.log('Processing voice input, file size:', req.file.size);

        // Step 1: Convert audio to text using Whisper API
        const transcription = await openai.audio.transcriptions.create({
            file: new File([req.file.buffer], 'audio.webm', { type: req.file.mimetype }),
            model: 'whisper-1',
            language: 'en', // Specify language for better accuracy
            response_format: 'text'
        });

        console.log('Transcription:', transcription);

        // Step 2: Use GPT to extract structured data from the transcription
        const extractionPrompt = `
Extract job posting information from this voice input: "${transcription}"

Please extract the following fields and return as JSON:
{
  "title": "job title/position",
  "companyName": "company name",
  "jobType": "Full-time/Part-time/Contract/Internship",
  "industry": "industry sector",
  "contactPersonName": "person's name",
  "contactPersonPhone": "phone number with +91 if Indian number"
}

Rules:
- If a field is not mentioned, set it to null
- For jobType, standardize to: Full-time, Part-time, Contract, or Internship
- For phone numbers, add +91 prefix if it's a 10-digit Indian number
- Clean up company names (remove "company", "ltd", etc.)
- Extract the actual person's name (remove titles like Mr, Mrs, etc.)

Return only the JSON object, no other text.`;

        const completion = await openai.chat.completions.create({
            model: 'gpt-4o-mini', // Using gpt-4o-mini for data extraction
            messages: [
                {
                    role: 'system',
                    content: 'You are an expert at extracting structured data from voice transcriptions. Always return valid JSON.'
                },
                {
                    role: 'user',
                    content: extractionPrompt
                }
            ],
            temperature: 0.1, // Low temperature for precise extraction
            max_tokens: 500,  // Limit tokens for extraction
            response_format: { type: "json_object" } // Ensure JSON output
        });

        const extractedData = JSON.parse(completion.choices[0].message.content);
        console.log('Extracted data:', extractedData);

        res.json({
            success: true,
            transcription,
            extractedData,
            message: 'Voice input processed successfully'
        });

    } catch (error) {
        console.error('Voice processing error:', error);

        // Handle specific OpenAI API errors
        if (error.code === 'insufficient_quota') {
            return res.status(429).json({
                error: 'OpenAI API quota exceeded',
                message: 'Please try again later or contact support'
            });
        }

        res.status(500).json({
            error: 'Failed to process voice input',
            message: error.message
        });
    }
});

module.exports = router;
