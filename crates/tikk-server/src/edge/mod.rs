use crate::compose::EdgeContext;

pub async fn run(context: EdgeContext) -> Result<(), String> {
    context.shutdown.requested().await;
    Ok(())
}
