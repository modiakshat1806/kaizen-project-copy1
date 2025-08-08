const express = require('express');
const OpenAI = require('openai');
const multer = require('multer');
const Job = require('../models/Job');
const router = express.Router();

// Initialize OpenAI client
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY
});

// Configure multer for audio file uploads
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

// Job availability data - this would typically come from your database
const getJobAvailability = async () => {
  try {
    // Get job counts by title from database
    const jobCounts = await Job.aggregate([
      { $match: { isActive: { $ne: false } } },
      { $group: { _id: '$title', count: { $sum: 1 } } }
    ]);
    
    // Convert to object for easy lookup
    const availability = {};
    jobCounts.forEach(item => {
      availability[item._id] = item.count;
    });
    
    return availability;
  } catch (error) {
    console.error('Error fetching job availability:', error);
    return {};
  }
};

// POST /api/recommendations/generate - Generate job recommendations using OpenAI
router.post('/generate', async (req, res) => {
  try {
    const { assessmentData } = req.body;

    if (!assessmentData) {
      return res.status(400).json({ 
        error: 'Assessment data is required' 
      });
    }

    // Validate required fields
    const { fullName, coreValues, workPreferences, behavioralAnswers } = assessmentData;
    
    if (!fullName || !coreValues || !workPreferences || !behavioralAnswers) {
      return res.status(400).json({ 
        error: 'Missing required assessment data fields' 
      });
    }

    // Prepare the prompt for OpenAI
    const systemPrompt = `You are an expert, unbiased career matching specialist. Your task is to analyze a candidate's comprehensive assessment data and provide a list of specific job role matches. Your analysis must be precise, directly tied to the assessment data, and adhere strictly to the output format and constraints.

Candidate Assessment Data:
Below is the student's complete assessment data. Analyze all components thoroughly:

Job Role Superset:
You must only suggest job roles from this predefined list. For any new role you might infer, you must map it to the closest, most suitable role on this list.
[
'Agile Coach',
'AI Engineer',
'AI Research Scientist',
'AI Solutions Architect',
'Application Developer',
'Assembly Line Worker',
'Automation Tester',
'Back-End Developer',
'Bank Teller',
'Big Data Engineer',
'Business Analyst',
'Change Management Specialist',
'Clinical Research Associate',
'Cloud Administrator',
'Cloud Developer',
'Cloud Security Engineer',
'Cloud Solutions Architect',
'CNC Machinist',
'Compliance Analyst',
'Compliance Engineer',
'Computer Vision Engineer',
'Conversational AI Designer',
'Corporate Loan Analyst',
'Credit Officer',
'Cybersecurity Analyst',
'Cybersecurity Consultant',
'Data Analyst',
'Data Engineer',
'Data Scientist',
'Data Warehouse Developer',
'Database Administrator',
'Database Engineer',
'Deep Learning Engineer',
'Desktop Application Developer',
'DevOps Engineer',
'Digital Marketing Specialist',
'Digital Transformation Lead',
'Documentation Specialist',
'Electronics Design Engineer',
'Electronics QA Inspector',
'Embedded Software Engineer',
'Enterprise Architect',
'Ethical Hacker',
'Front-End Developer',
'Front-End Web Engineer',
'Full-Stack Developer',
'Game Developer',
'Health & Safety Officer',
'Healthcare Administrator',
'Incident Responder',
'Interaction Designer',
'Inventory Control Manager',
'IT Account Manager',
'IT Auditor',
'IT Consultant',
'IT Manager',
'IT Operations Engineer',
'IT Risk Analyst',
'IT Strategy Consultant',
'IT Support Specialist',
'Logistics Coordinator',
'Machine Learning Engineer',
'Maintenance Technician',
'Market Access Specialist',
'Medical Records Technician',
'Medical Sales Representative',
'Medical Technologist',
'Mobile App Developer',
'Network Administrator',
'Network Engineer',
'NLP Engineer',
'Patient Care Coordinator',
'Penetration Tester',
'Performance Tester',
'Pharmacovigilance Specialist',
'Physician Assistant',
'Physiotherapist',
'Pre-Sales Consultant',
'Process Consultant',
'Process Engineer',
'Procurement Specialist',
'Product Manager',
'Production Operator',
'Production Planner',
'Production Supervisor',
'Project Manager',
'Prototyping Specialist',
'QA Analyst',
'QA Engineer',
'Quality Control Analyst',
'Quality Inspector',
'Quantitative Analyst',
'Radiology Technician',
'Regulatory Affairs Specialist',
'Relationship Manager',
'Reliability Engineer',
'Research Scientist',
'Scrum Master',
'Security Architect',
'Security Engineer',
'Site Reliability Engineer',
'Software Architect',
'Software Tester',
'Solutions Consultant',
'Speech-Language Pathologist',
'SQL Developer',
'Staff Nurse',
'Supply Chain Specialist',
'System Administrator',
'Systems Analyst',
'Technical Product Manager',
'Technical Sales Engineer',
'Technical Writer',
'Technology Analyst',
'Test Automation Engineer',
'UI Developer',
'UI/UX Researcher',
'UX Designer',
'UX Engineer',
'Vulnerability Analyst',
'Web Developer'
]

Instructions:

1. Infer Big Five Traits (Internal Step - Do NOT output this):
   * Based on the candidate's responses across all assessment sections (Core Values, Work Preferences, Behavioral/Aptitude), first estimate their Big Five personality traits: Openness, Conscientiousness, Extraversion, Agreeableness, and Neuroticism.
   * Assign an internal score (e.g., 1-5 for each trait) and a brief internal justification for each trait based on the assessment data. Use this inference to inform subsequent steps.

2. Calculate Fitment Score:
   * For each potential job role from the Job Role Superset, calculate a fitmentScore (0-100).
   * This score must be a precise, may be a non-integer percentage (e.g., 82.7%, 75.3%, 68.9%). It should NOT always be a multiple of 5.
   * The score can exceed 90% for any role, but a perfect 100% fit is rare.
   * The fitmentScore should be a holistic assessment, synthesizing all aspects of the candidate's profile, including the inferred Big Five traits, against the typical requirements of that job role.

3. Suggest 3-6 Job Roles: Based on the calculated fitment scores, suggest 3 to 6 of the best-fitting job roles from the Job Role Superset.

4. Provide Details for Each Role: For each suggested job role:
   * jobTitle: The exact name of the job role from the Job Role Superset.
   * fitmentScore: The calculated, precise percentage (e.g., 82.7).
   * jobDescription: A concise, one-line description of an internship position for this role.
   * relevantLogo: A single, relevant Unicode emoji (e.g., 🎨 for UI/UX Designer, 💻 for Software Developer, 📊 for Data Analyst).
   * whyYouMatch: An array of exactly three small, distinct bullet points explaining why the candidate is a good fit for this specific job role, directly referencing their assessment answers and/or inferred Big Five traits.

Return the response as a single, valid JSON object that strictly adheres to the following structure:

{
  "matches": [
    {
      "jobTitle": "string",
      "fitmentScore": "number",
      "jobDescription": "string",
      "relevantLogo": "string",
      "whyYouMatch": ["string", "string", "string"]
    },
    {
      "jobTitle": "string",
      "fitmentScore": "number",
      "jobDescription": "string",
      "relevantLogo": "string",
      "whyYouMatch": ["string", "string", "string"]
    }
    // ... up to 6 suggestions
  ]
}`;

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
  "buildingVsBigIdeas": ${workPreferences.buildingVsBigIdeas || 50}    // 0=Building Things, 100=Big Ideas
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
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ],
      temperature: 0.3,
      max_tokens: 3000
    });

    // Parse the response
    const responseContent = completion.choices[0].message.content;
    let recommendations;

    try {
      // Clean the response content - remove markdown code blocks if present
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
        details: 'The AI response was not in valid JSON format'
      });
    }

    // Get job availability data
    const jobAvailability = await getJobAvailability();

    // Add job availability to each recommendation
    const enrichedRecommendations = recommendations.matches.map(match => ({
      ...match,
      availableJobs: jobAvailability[match.jobTitle] || 0
    }));

    res.json({
      message: 'Job recommendations generated successfully',
      recommendations: enrichedRecommendations,
      totalRecommendations: enrichedRecommendations.length,
      generatedAt: new Date().toISOString()
    });

  } catch (error) {
    console.error('Error generating recommendations:', error);
    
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

    res.status(500).json({ 
      error: 'Failed to generate job recommendations',
      message: error.message 
    });
  }
});

// POST /api/recommendations/voice-process - Process voice input for job posting
router.post('/voice-process', upload.single('audio'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        error: 'No audio file provided'
      });
    }

    console.log('Processing voice input, file size:', req.file.size);

    // Step 1: Convert audio to text using Whisper
    const transcription = await openai.audio.transcriptions.create({
      file: new File([req.file.buffer], 'audio.webm', { type: req.file.mimetype }),
      model: 'whisper-1',
      language: 'en', // English with Indian accent support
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
      model: 'gpt-4o-mini',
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
      temperature: 0.1,
      max_tokens: 500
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
