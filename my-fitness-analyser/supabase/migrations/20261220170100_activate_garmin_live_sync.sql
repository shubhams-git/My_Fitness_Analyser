begin;
select cron.alter_job(jobid,active:=false) from cron.job where jobname='mfa-garmin-recovery';
select cron.schedule('mfa-garmin-live','15 seconds','select public.dispatch_garmin_live()');
commit;
