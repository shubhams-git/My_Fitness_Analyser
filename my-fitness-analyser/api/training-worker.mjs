// Acknowledge dispatches still arriving from the retired Gemini queue.
export default function trainingWorker(request,response){
 response.statusCode=request.method==='POST'?204:405;
 response.end();
}
