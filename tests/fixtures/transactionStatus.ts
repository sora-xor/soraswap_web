export const absentTransaction = (hash: string, headers?: HeadersInit) => {
  const code = 'pipeline_transaction_status_not_found';
  return Response.json({
    code, message: 'Transaction not found', details: { [code]: { hash, scope: 'global' } }
  }, { status: 404, headers });
};
