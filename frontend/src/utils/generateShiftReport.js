import pdfMake from "pdfmake/build/pdfmake";
import api from '../services/api';
import { formatDateInSydney } from '../utils/dateUtils';
import { uniqueShiftSampleSamplerLabels } from './airMonitoringSamplerDisplay';
import {
  buildAsbestosAirMonitoringFilename,
  buildFibreCountFilename,
  toReportReference,
  withRevisionAndExtension,
} from './reportFilenames';
import {
  buildLabReportFooter,
  FOOTER_TEXT_WIDTH,
  NATA_LOGO_FOOTER_WIDTH,
  NATA_LOGO_FOOTER_HEIGHT,
} from './pdfFooter';
import {
  buildVersionControlContent,
  loadVersionControlRows,
} from './versionControlPage';

// Helper to format date as DD/MM/YYYY in Sydney timezone (for report authorisation, samples received, issue dates)
function formatDate(dateStr) {
  if (!dateStr) return '';
  return formatDateInSydney(dateStr);
}

// Helper to format time as HH:mm
function formatTime(timeStr) {
  if (!timeStr) return '';
  // Remove seconds if present
  return timeStr.split(':').slice(0, 2).join(':');
}

// Helper to extract number from sample ID
function getSampleNumber(sampleID) {
  if (!sampleID) return 0;
  const match = sampleID.match(/\d+$/);
  return match ? parseInt(match[0]) : 0;
}

// Helper to load image as base64
async function loadImageAsBase64(imagePath) {
  try {
    let response;
    
    // Check if this is an API call (needs authentication) or a static asset
    if (imagePath.startsWith('/api/')) {
      // For API calls, use the existing API instance to get proper authentication
      // Remove the /api prefix since the API instance already has it in baseURL
      const apiPath = imagePath.substring(4); // Remove '/api' from the beginning
      response = await api.get(apiPath, { responseType: 'blob' });
    } else {
      // For static assets (logos), use fetch with frontend URL
      const baseUrl = process.env.NODE_ENV === 'development' ? "http://localhost:3000" : window.location.origin;
      const fullUrl = imagePath.startsWith('http') ? imagePath : `${baseUrl}${imagePath}`;
      
      response = await fetch(fullUrl);
    }
    
    if (!response.ok && !response.status) {
      console.error(`Failed to fetch ${imagePath}:`, response.status, response.statusText);
      return null;
    }
    
    // Handle blob from either fetch or axios
    const blob = response.data || await response.blob();
    
    // Debug: Check if the response is actually an image
    if (blob.size < 1000) {
      console.warn(`Small blob size (${blob.size} bytes) - might be an error response`);
      // Try to read as text to see what error message we're getting
    }
    
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        resolve(reader.result);
      };
      reader.onerror = (error) => {
        console.error(`FileReader error for ${imagePath}:`, error);
        reject(error);
      };
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    console.error(`Error loading image ${imagePath}:`, error);
    return null;
  }
}

// Helper function to add sample type indicator to location
const formatSampleLocation = (sample) => {
  if (!sample.location) return 'N/A';
  
  const location = sample.location;
  const sampleType = sample.type; // Use 'type' field, not 'sampleType'
  
  if (sampleType && sampleType.toLowerCase() === 'exposure') {
    return `${location} (E)`;
  } else if (sampleType && sampleType.toLowerCase() === 'clearance') {
    return `${location} (C)`;
  }
  
  return location;
};

// Format fibre count for PDF so decimals (e.g. 2.5 for half fibres) display correctly; pass as string so pdfmake doesn't drop decimals
const formatFibreCountForPdf = (value) => {
  if (value == null || value === '') return '-';
  return String(value);
};

// Add this helper function at the top of the file
const formatReportedConcentration = (sample) => {
  if (!sample.analysis) return '-';
  
  // Failed samples (e.g. flowrate failure) do not have a fibre concentration
  if (sample.status === 'failed') {
    return '-';
  }
  
  // Check for uncountable due to dust first (handle both boolean true and string "true")
  if (sample.analysis.uncountableDueToDust === true || sample.analysis.uncountableDueToDust === 'true') {
    return 'UDD';
  }
  
  // If sample is uncountable
  if (sample.analysis.edgesDistribution === 'fail' || sample.analysis.backgroundDust === 'fail') {
    return { text: 'Uncountable', color: 'red' };
  }
  
  // If it's a field blank
  if (sample.location === 'Field blank') {
    return '-';
  }
  
  // Get the reported concentration
  const reportedConc = sample.analysis.reportedConcentration;
  if (!reportedConc) return '-';
  
  // If it's already a string (like "<0.01"), return it as is
  if (typeof reportedConc === 'string' && reportedConc.startsWith('<')) {
    return reportedConc;
  }
  
  // If it's a number, format it to 2 decimal places
  if (typeof reportedConc === 'number') {
    return reportedConc.toFixed(2);
  }
  
  // If it's a string that represents a number, parse it and format to 2 decimal places
  if (typeof reportedConc === 'string') {
    const numValue = parseFloat(reportedConc);
    if (!isNaN(numValue)) {
      return numValue.toFixed(2);
    }
  }
  
  return reportedConc;
};

export async function generateShiftReport({ shift, job, samples, project, openInNewTab, returnPdfData = false, returnPdfBundle = false, sitePlanData = null, isClientSupplied = false }) {
  // Ensure job is an object
  if (typeof job !== 'object' || job === null) {
    console.warn('job is not an object, using empty object:', job);
    job = {};
  }

  // Check if any sample has nextDay set to true
  const hasNextDaySample = samples && samples.some(sample => sample.nextDay === true);
  
  // Calculate sample dates
  let sampleDateLabel = isClientSupplied ? 'Samples Received: ' : 'Sample Date: ';
  let sampleDateValue = shift?.date ? formatDate(shift.date) : 'N/A';
  
  if (hasNextDaySample && shift?.date) {
    sampleDateLabel = isClientSupplied ? 'Samples Received: ' : 'Sample Dates: ';
    const startDate = new Date(shift.date);
    const endDate = new Date(startDate);
    endDate.setDate(endDate.getDate() + 1);
    sampleDateValue = `${formatDate(startDate)} - ${formatDate(endDate)}`;
  }

  const projectID =
    job?.projectID ||
    job?.projectId?.projectID ||
    project?.projectID ||
    (samples?.[0]?.fullSampleID ? samples[0].fullSampleID.substring(0, 8) : '') ||
    job?.jobID ||
    job?.id ||
    '';
  const siteName =
    project?.name ||
    job?.projectId?.name ||
    '';
  const isAuthorised = Boolean(
    shift?.reportApprovedBy && String(shift.reportApprovedBy).trim(),
  );
  let issueDate = isAuthorised ? shift?.reportIssueDate || null : null;
  const revision = shift?.revision || 0;
  const sequenceNumber = shift?.sequenceNumber;
  const filenameBuilder = isClientSupplied
    ? buildFibreCountFilename
    : buildAsbestosAirMonitoringFilename;
  const reportReference = isAuthorised
    ? toReportReference(shift?.reportReference) ||
      toReportReference(
        filenameBuilder({
          projectId: projectID,
          siteName,
          reportIssueDate: issueDate,
          sequenceNumber,
          includeRevision: false,
          includeExtension: false,
        }),
      )
    : toReportReference(
        filenameBuilder({
          projectId: projectID,
          siteName,
          reportIssueDate: null,
          includeRevision: false,
          includeExtension: false,
        }),
      );
  const filename = withRevisionAndExtension(reportReference, revision, true);
  const versionRows = await loadVersionControlRows({
    reportType: isClientSupplied
      ? "fibre_count"
      : shift?.jobModel === "LeadRemovalJob"
        ? "lead_shift"
        : "shift",
    reportId: shift?._id,
    revision,
    approvedBy: shift?.reportApprovedBy,
    issueDate,
  });
  const currentVersionDate = versionRows.find((row) => row.number === revision)?.rawDate;
  if (currentVersionDate) issueDate = currentVersionDate;
  const versionControlContent = buildVersionControlContent(versionRows);
  
  // Determine base URL for fonts - use window.location.origin to avoid CORS issues
  // Use window.location.origin to load fonts from the same origin as the app
  // This prevents CORS errors when accessing from different domains
  const baseUrl = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    ? 'http://localhost:3000' 
    : window.location.origin;

pdfMake.fonts = {
  Gothic: {
    normal: `${baseUrl}/fonts/static/Gothic-Regular.ttf`,
    bold: `${baseUrl}/fonts/static/Gothic-Bold.ttf`,
    italics: `${baseUrl}/fonts/static/Gothic-Italic.ttf`,
    bolditalics: `${baseUrl}/fonts/static/Gothic-BoldItalic.ttf`
  }
};
  
  // Load logos
  const companyLogo = await loadImageAsBase64('/logo.png');
  const nataLogo = await loadImageAsBase64('/NATA_logo.png');

  // Load site plan image if available
  let sitePlanImage = null;
  if (sitePlanData?.sitePlanData?.staticMapUrl) {
    try {
      sitePlanImage = await loadImageAsBase64(sitePlanData.sitePlanData.staticMapUrl);
      if (!sitePlanImage) {
        sitePlanImage = null;
      }
    } catch (error) {
      console.error("Failed to load site plan image:", error);
      sitePlanImage = null;
    }
  }

  // Sort samples
  const sortedSamples = [...samples].sort((a, b) => {
    const aNum = getSampleNumber(a.fullSampleID);
    const bNum = getSampleNumber(b.fullSampleID);
    return aNum - bNum;
  });

  const totalSamples = sortedSamples.length;

  const reportDetailsColumns = [
    {
      text: [{ text: 'L&D Job Reference: ', bold: true }, { text: job?.projectId?.projectID || 'N/A' }],
      style: 'tableContent',
      margin: [0, 0, 0, 2],
      width: '50%'
    }
  ];

  if (isClientSupplied) {
    reportDetailsColumns.push({
      text: [{ text: 'Number of Samples: ', bold: true }, { text: `${totalSamples}` }],
      style: 'tableContent',
      margin: [0, 0, 0, 2],
      width: '50%'
    });
  } else {
    const shiftRemovalist =
      typeof shift?.asbestosRemovalist === 'string'
        ? shift.asbestosRemovalist.trim()
        : '';
    reportDetailsColumns.push({
      text: [{ text: 'Asbestos Removalist: ', bold: true }, { text: shiftRemovalist || job?.asbestosRemovalist || 'N/A' }],
      style: 'tableContent',
      margin: [0, 0, 0, 2],
      width: '50%'
    });
  }

  const shiftSampledByText = (() => {
    if (isClientSupplied) return 'Client';
    if (shift?.supervisor) {
      const s = shift.supervisor;
      return `${s.firstName || ''} ${s.lastName || ''}`.trim() || 'N/A';
    }
    const labels = uniqueShiftSampleSamplerLabels(samples);
    if (labels.length > 0) return labels.join(', ');
    if (shift?.defaultSampler) {
      const ds = shift.defaultSampler;
      return `${ds.firstName || ''} ${ds.lastName || ''}`.trim() || 'N/A';
    }
    return 'N/A';
  })();

  // Document definition
  const docDefinition = {
    pageSize: "A4",
    // Increase top margin to account for header on page 2+
    // Header is approximately 90px tall, so we add that to the base 30px margin
    pageMargins: [40, 120, 40, 90],
    defaultStyle: {
      font: 'Gothic'
    },
    images: {
      ...(nataLogo ? { nataLogo: nataLogo } : {}),
      ...(companyLogo ? { companyLogo: companyLogo } : {})
    },
    // Header function for all pages - logo/company info only (title is in content)
    header: companyLogo ? function(currentPage, pageCount) {
      return {
        stack: [
          {
            columns: [
              { image: 'companyLogo', width: 165 },
              {
                stack: [
                  { 
                    text: 'Lancaster & Dickenson Consulting Pty Ltd', 
                    fontSize: 9,
                    margin: [0, 1, 0, 1],
                    color: "black",
                    lineHeight: 1.5
                  },
                  { 
                    text: '4/6 Dacre Street, Mitchell ACT 2911', 
                    fontSize: 9,
                    margin: [0, 1, 0, 1],
                    color: "black",
                    lineHeight: 1.5
                  },
                  { 
                    text: 'W: www.landd.com.au', 
                    fontSize: 9,
                    margin: [0, 1, 0, 1],
                    color: "black",
                    lineHeight: 1.5
                  },
                ],
                alignment: 'right',
              },
            ],
            margin: [0, 0, 0, 4],
          },
          {
            canvas: [
              {
                type: 'line',
                x1: 0, y1: 0, x2: 520, y2: 0,
                lineWidth: 1.5,
                lineColor: '#16b12b'
              }
            ],
            margin: [0, 0, 0, 10]
          }
        ],
        margin: [40, 30, 40, 0]
      };
    } : undefined,
    styles: {
      header: {
        fontSize: 12,
        bold: true,
        margin: [0, 0, 0, 1],
      },
      subheader: {
        fontSize: 9,
        bold: false,
        margin: [0, 1, 0, 1],
        color: "black",
        lineHeight: 1.5,
      },
      tableHeader: {
        bold: true,
        fontSize: 9,
        color: "black",
      },
      tableContent: {
        fontSize: 8,
      },
      notes: {
        fontSize: 8,
        margin: [0, 5, 0, 2],
      },
    },
    content: [
      // Page 1 Content
      {
        stack: [
          // Report title
          { text: isClientSupplied ? 'ASBESTOS FIBRE COUNT REPORT' : 'AIRBORNE ASBESTOS FIBRE ESTIMATION TEST REPORT', style: 'header', margin: [0, -10, 0, 10], alignment: 'center' },
          
          // Client and Lab details in single table
          {
            table: {
              headerRows: 1,
              widths: ['50%', '50%'],
              body: [
                [
                  { text: 'CLIENT DETAILS', style: 'tableHeader', fillColor: '#f0f0f0' },
                  { text: 'LABORATORY DETAILS', style: 'tableHeader', fillColor: '#f0f0f0' }
                ],
                [
                  {
                    stack: [
                      { text: [ { text: 'Client Name: ', bold: true }, { text: project?.client?.name || job?.projectId?.client?.name || '' } ], style: 'tableContent', margin: [0, 0, 0, 2] },
                      { text: [ { text: 'Client Contact: ', bold: true }, { text: project?.projectContact?.name || job?.projectId?.projectContact?.name || job?.projectId?.client?.contact1Name || '' } ], style: 'tableContent', margin: [0, 0, 0, 2] },
                      { text: [ { text: 'Email: ', bold: true }, { text: project?.projectContact?.email || job?.projectId?.projectContact?.email || job?.projectId?.client?.contact1Email || job?.projectId?.client?.invoiceEmail || job?.projectId?.client?.contact2Email || 'N/A' } ], style: 'tableContent', margin: [0, 0, 0, 2] },
                      { text: [ { text: isClientSupplied ? 'Client Reference: ' : 'Site Name: ', bold: true }, { text: project?.name || job?.projectId?.name || '' } ], style: 'tableContent', margin: [0, 0, 0, 2] },
                    ]
                  },
                  {
                    stack: [
                      { text: [ { text: 'Address: ', bold: true }, { text: '4/6 Dacre Street, Mitchell ACT 2911' } ], style: 'tableContent', margin: [0, 0, 0, 2] },
                      { text: [ { text: 'Email: ', bold: true }, { text: 'laboratory@landd.com.au' } ], style: 'tableContent', margin: [0, 0, 0, 2] },
                      { text: [ { text: 'Lab Manager: ', bold: true }, { text: 'Jordan Smith' } ], style: 'tableContent', margin: [0, 0, 0, 2] },
                    ]
                  }
                ]
              ]
            },
            layout: {
              hLineWidth: function(i, node) {
                return (i === 0 || i === node.table.body.length) ? 1 : 0.5;
              },
              vLineWidth: function(i, node) {
                return (i === 0 || i === node.table.widths.length) ? 1 : 0.5;
              },
              hLineColor: function(i, node) {
                return 'gray';
              },
              vLineColor: function(i, node) {
                return 'gray';
              },
              paddingLeft: function(i, node) { return 4; },
              paddingRight: function(i, node) { return 4; },
              paddingTop: function(i, node) { return 2; },
              paddingBottom: function(i, node) { return 2; },
            },
            margin: [0, 0, 0, 10],
          },
          
          // Report Details in table
          {
            table: {
              headerRows: 1,
              widths: ['100%'],
              body: [
                [
                  { text: 'REPORT DETAILS', style: 'tableHeader', fillColor: '#f0f0f0' }
                ],
                [
                  {
                    columns: [
                      ...reportDetailsColumns
                    ]
                  }
                ],
                ...(isClientSupplied
                  ? []
                  : [
                      [
                        {
                          text: [
                            { text: 'Description of Works: ', bold: true },
                            {
                              text:
                                shift?.descriptionOfWorks ||
                                job?.description ||
                                'N/A',
                            },
                          ],
                          style: 'tableContent',
                          margin: [0, 0, 0, 2],
                        },
                      ],
                    ]),
                [
                  {
                    columns: [
                      {
                        text: [ { text: 'Sampled by: ', bold: true }, { text: shiftSampledByText } ],
                        style: 'tableContent',
                        margin: [0, 0, 0, 2],
                        width: '50%'
                      },
                      {
                        text: [ { text: sampleDateLabel, bold: true }, { text: sampleDateValue } ],
                        style: 'tableContent',
                        margin: [0, 0, 0, 2],
                        width: '50%'
                      }
                    ]
                  }
                ],
                [
                  {
                    columns: [
                      {
                        text: [ { text: 'Analysed by: ', bold: true }, { text: shift?.analysedBy || 'Jordan Smith' } ],
                        style: 'tableContent',
                        margin: [0, 0, 0, 2],
                        width: '50%'
                      },
                      {
                        text: [ { text: 'Analysis Date: ', bold: true }, { text: shift?.analysisDate ? formatDate(shift.analysisDate) : 'N/A' } ],
                        style: 'tableContent',
                        margin: [0, 0, 0, 2],
                        width: '50%'
                      },
                    ]
                  }
                ],
                [
                  {
                    columns: [
                      {
                        text: [ 
                          { text: 'Report Authorised by: ', bold: true }, 
                          { 
                            text: shift?.reportApprovedBy || 'Pending authorisation',
                            color: (!shift?.reportApprovedBy) ? 'red' : 'black'
                          } 
                        ],
                        style: 'tableContent',
                        margin: [0, 0, 0, 2],
                        width: '50%'
                      },
                      {
                        text: [
                          { text: 'Report Issue Date: ', bold: true },
                          {
                            text: issueDate ? formatDate(issueDate) : 'Pending authorisation',
                            color: issueDate ? 'black' : 'red',
                          },
                        ],
                        style: 'tableContent',
                        margin: [0, 0, 0, 2],
                        width: '50%'
                      }

                    ]
                  }
                ]
              ]
            },
            layout: {
              hLineWidth: function(i, node) {
                return (i === 0 || i === 1 || i === node.table.body.length) ? 1 : 0;
              },
              vLineWidth: function(i, node) {
                return (i === 0 || i === node.table.widths.length) ? 1 : 0.5;
              },
              hLineColor: function(i, node) {
                return 'gray';
              },
              vLineColor: function(i, node) {
                return 'gray';
              },
              paddingLeft: function(i, node) { return 4; },
              paddingRight: function(i, node) { return 4; },
              paddingTop: function(i, node) { return 2; },
              paddingBottom: function(i, node) { return 2; },
            },
            margin: [0, 0, 0, 10],
          },
          
          // Test Specifications and Notes in bordered table
          {
            table: {
              headerRows: 0,
              widths: ['100%'],
              body: [
                [
                  {
                    stack: [
                      {
                        text: 'Test Specifications',
                        style: 'header',
                        margin: [0, 0, 0, 3],
                        fontSize: 9
                      },
                      {
                        text: 'NOHSC: Guidance Note on the Membrane Filter Method for Estimating Airborne Asbestos Fibres [NOHSC: 3003 (2005)] and methods identified in Section B of the L & D Laboratory Manual',
                        margin: [0, 0, 0, 5],
                        fontSize: 8,
                      },
                      {
                        text: 'Notes',
                        style: 'header',
                        margin: [0, 10, 0, 3],
                        fontSize: 9,
                      },
                      {
                        stack: (() => {
                          // Check if any sample has uncountableDueToDust set to true (handle both boolean and string)
                          const hasUDDSample = samples && samples.some(sample => 
                            sample.analysis?.uncountableDueToDust === true || 
                            sample.analysis?.uncountableDueToDust === 'true'
                          );
                          
                          if (isClientSupplied) {
                            const notes = [
                              { text: '1. The analysed samples covered by this report along with the site and sample descriptions were supplied by a third party. L&D makes no claim to the validity of the samples collected or the accompanying descriptions.', style: 'notes' },
                              { text: '2. Report must not be reproduced except in full.', style: 'notes' },
                              { text: '3. This report relates to samples provided by a third party and the results within apply to the samples as received.', style: 'notes' },
                              { text: '4. Accredited for compliance with ISO/IEC 17025 – Testing. Accreditation no: 19512', style: 'notes' },
                            ];
                            if (hasUDDSample) {
                              notes.push({ text: '* UDD = sample was uncountable due to heavy dust loading', style: 'notes' });
                            }
                            return notes;
                          } else {
                            const notes = [
                              { text: '1. Samples taken from the direct flow of negative air units are reported as a fibre count only', style: 'notes' },
                              { text: '2. The NOHSC: 3003 (2005) recommended Control Level for all forms of asbestos is 0.01 fibres/mL', style: 'notes' },
                              { text: '3. Safe Work Australia\'s recommended Exposure Standard for all forms of asbestos is 0.1 fibres/mL', style: 'notes' },
                              { text: '4. AFC = air fibre concentration (fibres/ml)', style: 'notes' },
                              { text: '5. An E in brackets is used to denote exposure monitoring was conducted, a C indicates clearance monitoring.', style: 'notes' },
                              { text: '6. The results of the testing relate only to the samples as supplied to the laboratory.', style: 'notes' },
                              { text: '7. Accredited for compliance with ISO/IEC 17025 – Testing. Accreditation no: 19512', style: 'notes' },
                            ];
                            if (hasUDDSample) {
                              notes.push({ text: '* UDD = sample was uncountable due to heavy dust loading', style: 'notes' });
                            }
                            return notes;
                          }
                        })(),
                        margin: [0, 0, 0, 3],
                      }
                    ]
                  }
                ]
              ]
            },
            layout: {
              hLineWidth: function(i, node) {
                return 1;
              },
              vLineWidth: function(i, node) {
                return 1;
              },
              hLineColor: function(i, node) {
                return 'gray';
              },
              vLineColor: function(i, node) {
                return 'gray';
              },
              paddingLeft: function(i, node) { return 8; },
              paddingRight: function(i, node) { return 8; },
              paddingTop: function(i, node) { return 8; },
              paddingBottom: function(i, node) { return 8; },
            },
            margin: [0, 0, 0, 10],
          },
          
          // Sample Results Table

          {
            table: {
              headerRows: 1,
              dontBreakRows: true, // Prevent table rows from breaking across pages
              widths: isClientSupplied 
                ? ['25%', '40%', '17%', '18%'] 
                : ['16%', '35%', '7%', '7%', '9%', '7%', '7%', '12%'],
              body: [
                isClientSupplied 
                  ? [
                      { text: 'L&D Sample Ref', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' },
                      { text: 'Client Sample Reference', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' },
                      { text: 'Field Count', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' },
                      { text: 'Fibre Count', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' }
                    ]
                  : [
                      { text: 'L&D Sample Ref', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' },
                      { text: 'Sample Location', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' },
                      { text: 'Time On', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' },
                      { text: 'Time Off', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' },
                      { text: 'Ave flow (L/min)', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' },
                      { text: 'Field Count', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' },
                      { text: 'Fibre Count', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' },
                      { text: 'Reported AFC', style: 'tableHeader', fontSize: 8, bold: true, fillColor: '#f0f0f0' }
                    ],
                ...sortedSamples.map(sample => {
                  if (isClientSupplied) {
                    const uncountableDueToDust = sample.analysis?.uncountableDueToDust === true || sample.analysis?.uncountableDueToDust === 'true';
                    const isFailed = sample.status === "failed";
                    // For failed samples: show optional fibre count values when conducted (each cell independently), otherwise '-'
                    const fieldCountText = isFailed
                      ? (sample.analysis?.fieldsCounted != null ? sample.analysis.fieldsCounted : '-')
                      : (uncountableDueToDust ? '-' : ((sample.analysis?.fieldsCounted !== undefined && sample.analysis?.fieldsCounted !== null) ? sample.analysis.fieldsCounted : 'N/A'));
                    const fibreCountText = isFailed
                      ? (sample.analysis?.fibresCounted != null ? sample.analysis.fibresCounted : '-')
                      : (uncountableDueToDust ? '-' : ((sample.analysis?.fibresCounted !== undefined && sample.analysis?.fibresCounted !== null) ? sample.analysis.fibresCounted : 'N/A'));
                    return [
                      { text: sample.fullSampleID || sample.sampleID || 'N/A', style: 'tableContent' },
                      { text: formatSampleLocation(sample), style: 'tableContent' },
                      { text: fieldCountText, style: 'tableContent' },
                      { text: formatFibreCountForPdf(fibreCountText), style: 'tableContent' }
                    ];
                  } else {
                    const uncountableDueToDust = sample.analysis?.uncountableDueToDust === true || sample.analysis?.uncountableDueToDust === 'true';
                    const isFailed = sample.status === "failed";
                    // For failed samples: show optional fibre count values when conducted (each cell independently), otherwise '-'
                    const fieldCountText = isFailed
                      ? (sample.analysis?.fieldsCounted != null ? sample.analysis.fieldsCounted : '-')
                      : (uncountableDueToDust ? '-' : ((sample.analysis?.fieldsCounted !== undefined && sample.analysis?.fieldsCounted !== null) ? sample.analysis.fieldsCounted : 'N/A'));
                    const fibreCountText = isFailed
                      ? (sample.analysis?.fibresCounted != null ? sample.analysis.fibresCounted : '-')
                      : (uncountableDueToDust ? '-' : ((sample.analysis?.fibresCounted !== undefined && sample.analysis?.fibresCounted !== null) ? sample.analysis.fibresCounted : 'N/A'));
                    return [
                      { text: sample.fullSampleID || sample.sampleID || 'N/A', style: 'tableContent' },
                      { text: formatSampleLocation(sample), style: 'tableContent' },
                      { text: sample.startTime ? formatTime(sample.startTime) : '-', style: 'tableContent' },
                      { text: sample.endTime ? formatTime(sample.endTime) : '-', style: 'tableContent' },
                      { 
                        text: isFailed 
                          ? [{ text: 'Failed', color: 'red', bold: true }]
                          : (sample.averageFlowrate ? sample.averageFlowrate.toFixed(1) : '-'), 
                        style: 'tableContent'
                      },
                      { text: fieldCountText, style: 'tableContent' },
                      { text: formatFibreCountForPdf(fibreCountText), style: 'tableContent' },
                      { 
                        text: formatReportedConcentration(sample),
                        style: 'tableContent',
                        ...(typeof formatReportedConcentration(sample) === 'object' && formatReportedConcentration(sample).color ? { color: formatReportedConcentration(sample).color } : {})
                      }
                    ];
                  }
                })
              ]
            },
            layout: {
              hLineWidth: function(i, node) {
                return 1;
              },
              vLineWidth: function(i, node) {
                return (i === 0 || i === node.table.widths.length) ? 1 : 0.5;
              },
              hLineColor: function(i, node) {
                return 'gray';
              },
              vLineColor: function(i, node) {
                return 'gray';
              },
              paddingLeft: function(i, node) { return 4; },
              paddingRight: function(i, node) { return 4; },
              paddingTop: function(i, node) { 
                // Increase row height by 75% for client supplied reports (4 * 1.75 = 7)
                return isClientSupplied ? 7 : 4; 
              },
              paddingBottom: function(i, node) { 
                // Increase row height by 75% for client supplied reports (4 * 1.75 = 7)
                return isClientSupplied ? 7 : 4; 
              },
            },
            margin: [0, 0, 0, 2]
          },
        ]
      },

      versionControlContent,

      // Site Plan Page (if site plan data exists)
      ...(sitePlanData?.sitePlan && sitePlanData?.sitePlanData ? [
        {
          text: '',
          pageBreak: 'before'
        },
        {
          stack: [
            { text: 'SITE PLAN', style: 'header', margin: [-10, -5, 0, 10], alignment: 'center' },
            
            // Site plan diagram with North indicator overlay
            {
              stack: [
                {
                  image: sitePlanImage,
                  // A4 width (595.28) - left margin (40) - right margin (40) = 515.28 points
                  // Use exact width to match sampling locations table
                  width: 515.28, // Full content width
                  margin: [0, 0, 0, 0]
                },
                {
                  // North indicator positioned at top-right of image
                  // Image starts at x=40 (left margin), width=515.28, so right edge is at 555.28
                  // Position indicator 30px from right edge: 40 + 515.28 - 30 = 525.28
                  absolutePosition: { x: 525, y: 180 },
                  stack: [
                    {
                      canvas: [
                        // White background circle
                        {
                          type: 'ellipse',
                          x: 0,
                          y: 5,
                          r1: 20,
                          r2: 20,
                          color: 'white',
                          fillOpacity: 0.9
                        },
                        // Arrow pointing up
                        {
                          type: 'line',
                          x1: 0,
                          y1: 8,
                          x2: 0,
                          y2: -8,
                          lineWidth: 2,
                          lineColor: '#333333'
                        },
                        // Arrow head left
                        {
                          type: 'line',
                          x1: 1,
                          y1: -8,
                          x2: -4,
                          y2: -4,
                          lineWidth: 2,
                          lineColor: '#333333'
                        },
                        // Arrow head right
                        {
                          type: 'line',
                          x1: -1,
                          y1: -8,
                          x2: 4,
                          y2: -4,
                          lineWidth: 2,
                          lineColor: '#333333'
                        }
                      ]
                    },
                    {
                      text: 'N',
                      color: '#333333',
                      fontSize: 12,
                      bold: true,
                      absolutePosition: { x: 520, y: 188 }
                    }
                  ]
                }
              ],
              margin: [0, 0, 0, 15]
            },

            // Sampling locations table below the map
            {
              table: {
                headerRows: 1,
                widths: ['100%'],
                body: [
                  [
                    { text: 'SAMPLING LOCATIONS', style: 'tableHeader', fillColor: '#f0f0f0' }
                  ],
                  [
                    {
                      stack: [
                        ...sitePlanData.sitePlanData.markers
                          .filter(marker => marker.type === 'sampling_point')
                          .map((marker, index) => {
                            const letter = String.fromCharCode(65 + index); // A, B, C, etc.
                            const sampleNumber = marker.sampleNumber || marker.label || 'N/A';
                            
                            // Find the actual sample to get its location/description
                            const sample = samples.find(s => s.sampleNumber === sampleNumber || s.fullSampleID === sampleNumber);
                            const sampleLocation = sample?.location || marker.description || 'Sampling location';
                            const fullSampleID = sample?.fullSampleID || sampleNumber;
                            
                            return {
                              text: [ 
                                { text: `${letter}: `, bold: true, color: '#ff4444' }, 
                                { text: `${sampleLocation} - ${fullSampleID}` } 
                              ], 
                              style: 'tableContent', 
                              margin: [0, 0, 0, 2] 
                            };
                          })
                      ]
                    }
                  ]
                ]
              },
              layout: {
                hLineWidth: function(i, node) {
                  return (i === 0 || i === node.table.body.length) ? 1 : 0.5;
                },
                vLineWidth: function(i, node) {
                  return 1;
                },
                hLineColor: function(i, node) {
                  return (i === 0 || i === node.table.body.length) ? '#000000' : '#cccccc';
                },
                vLineColor: function(i, node) {
                  return '#000000';
                }
              },
              margin: [0, 0, 0, 10]
            },

            // Note about map
            {
              text: [
                { text: 'Note: ', bold: true },
                { text: 'Sample locations are approximates. Marker letters correspond to the locations listed in the sampling locations table above.' }
              ],
              style: 'notes',
              alignment: 'left',
              margin: [0, 0, 0, 0]
            }
          ]
        }
      ] : [])
    ],
    footer: (function(nataLogo, job, sortedSamples, companyLogo) {
      return function(currentPage, pageCount) {
        if (isClientSupplied) {
          return buildLabReportFooter({
            reportReference,
            revision: shift?.revision || 0,
            currentPage,
            pageCount,
            hasNataLogo: !!nataLogo,
            lineSpacing: 8,
            lineWidth: 1.5,
          });
        }

        const footerBlocks = [];
        footerBlocks.push({
          canvas: [
            { type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1.5, lineColor: '#16b12b' },
          ],
          margin: [0, 0, 0, 8],
        });
        footerBlocks.push({
          columns: [
            {
              width: FOOTER_TEXT_WIDTH,
              stack: [
                { text: `Report Reference: ${reportReference}`, fontSize: 8, margin: [0, 4, 4, 0] },
                { text: `Revision: ${shift?.revision || 0}`, fontSize: 8, margin: [0, 8, 0, 0] },
                { text: `Page ${currentPage} of ${pageCount}`, fontSize: 8, margin: [0, 8, 0, 4] },
              ],
              alignment: 'left',
            },
            {
              width: NATA_LOGO_FOOTER_WIDTH,
              stack: nataLogo
                ? [{
                    image: 'nataLogo',
                    width: NATA_LOGO_FOOTER_WIDTH,
                    height: NATA_LOGO_FOOTER_HEIGHT,
                    alignment: 'right',
                  }]
                : [],
              alignment: 'right',
            },
          ],
        });

        return {
          stack: footerBlocks,
          margin: [40, 10, 40, 0],
        };
      };
    })(nataLogo, job || {}, sortedSamples, companyLogo)
  };

  const pdfDoc = pdfMake.createPdf(docDefinition, undefined, undefined, {
    // Security options to prevent text selection/copying
    permissions: {
      printing: 'highResolution',
      modifying: false,
      copying: false,
      annotating: false,
      fillingForms: false,
      contentAccessibility: false,
      documentAssembly: false
    }
  });
  if (returnPdfData || returnPdfBundle) {
    return new Promise((resolve) => {
      pdfDoc.getDataUrl((dataUrl) => {
        resolve(returnPdfBundle ? { dataUrl, filename } : dataUrl);
      });
    });
  } else {
    if (openInNewTab) {
      pdfDoc.open({}, undefined, filename);
    } else {
      pdfDoc.download(filename);
    }
  }
} 