import { analysisJobId, runAnalysisRefresh } from '../cloud/analysis-refresh.mjs';
import { SupabaseApi, cloudConfig } from '../cloud/supabase.mjs';

export default async function trainingWorker(request,response){
  response.setHeader('Cache-Control','no-store');
  if(request.method!=='POST'){response.statusCode=405;response.end();return;}
  try {
    const body=typeof request.body==='string'||Buffer.isBuffer(request.body)?JSON.parse(request.body.toString()):request.body;
    // Older Gemini dispatches may still be in flight during cutover.
    if(body?.version===2){
      if(!analysisJobId.test(body.id??'')||!analysisJobId.test(body.capability??'')){
        response.statusCode=400;response.end();return;
      }
      await runAnalysisRefresh(new SupabaseApi(cloudConfig(),null),body);
    }
    response.statusCode=204;
  }catch(error){
    console.warn('Analysis worker could not complete',Number.isInteger(error.status)?error.status:'internal');
    response.statusCode=503;
  }
  response.end();
}
