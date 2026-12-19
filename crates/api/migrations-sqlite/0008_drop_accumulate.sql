UPDATE accounts SET
    document_count = document_count - (SELECT COUNT(*) FROM documents WHERE account_id = accounts.id AND kind = 'accumulate_rules'),
    document_bytes = document_bytes - (SELECT COALESCE(SUM(size), 0) FROM documents WHERE account_id = accounts.id AND kind = 'accumulate_rules'),
    purged_through_seq = MAX(purged_through_seq, (SELECT MAX(seq) FROM documents WHERE account_id = accounts.id AND kind = 'accumulate_rules'))
WHERE id IN (SELECT account_id FROM documents WHERE kind = 'accumulate_rules');

DELETE FROM documents WHERE kind = 'accumulate_rules';
DELETE FROM document_kinds WHERE kind = 'accumulate_rules';

DROP TABLE accumulate_claims;
DROP TABLE accumulate_runs;
DROP TABLE accumulate_leases;
